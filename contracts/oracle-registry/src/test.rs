#![cfg(test)]

use super::*;
use soroban_sdk::{testutils::Address as _, token, Address, BytesN, Env, String};

fn setup(env: &Env) -> (OracleRegistryContractClient<'_>, Address) {
    let id = env.register(OracleRegistryContract, ());
    let client = OracleRegistryContractClient::new(env, &id);
    let admin = Address::generate(env);
    client.initialize(&admin);
    (client, admin)
}

#[test]
fn test_register_rotate_and_status() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, admin) = setup(&env);
    assert!(client.try_initialize(&admin).is_err());

    let owner = Address::generate(&env);
    let stranger = Address::generate(&env);
    let pk1 = BytesN::from_array(&env, &[0x11; 32]);
    let pk2 = BytesN::from_array(&env, &[0x22; 32]);

    let id = client.register_oracle(
        &owner,
        &String::from_str(&env, "ChainPulse Uptime"),
        &String::from_str(&env, "cloud-uptime"),
        &pk1,
    );
    assert_eq!(id, 1);
    assert_eq!(client.oracle_count(), 1);
    assert!(client.is_active(&1));

    client.rotate_pubkey(&1, &pk2);
    assert_eq!(client.get_oracle(&1).pubkey, pk2);

    assert!(client.try_set_oracle_status(&stranger, &1, &false).is_err());
    client.set_oracle_status(&admin, &1, &false);
    assert!(!client.is_active(&1));
    client.set_oracle_status(&owner, &1, &true);
    assert!(client.is_active(&1));
}

#[test]
fn test_oracle_staking_unstaking_and_slashing() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin) = setup(&env);
    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token_client = token::Client::new(&env, &sac.address());
    let stellar_asset = token::StellarAssetClient::new(&env, &sac.address());

    client.configure_staking(&sac.address(), &1_000_000);

    let owner = Address::generate(&env);
    let slasher = Address::generate(&env);
    let recipient = Address::generate(&env);
    stellar_asset.mint(&owner, &5_000_000);

    let pk = BytesN::from_array(&env, &[0x33; 32]);
    let id = client.register_oracle(
        &owner,
        &String::from_str(&env, "Bonded Oracle"),
        &String::from_str(&env, "cloud-uptime"),
        &pk,
    );

    // Without stake, oracle is inactive when min_stake > 0
    assert!(!client.is_active(&id));
    assert!(!client.has_sufficient_stake(&id));
    assert!(client.try_set_oracle_status(&owner, &id, &true).is_err());

    // Stake 1_500_000 -> becomes active
    let staked = client.stake_oracle(&id, &1_500_000);
    assert_eq!(staked, 1_500_000);
    assert!(client.is_active(&id));
    assert!(client.has_sufficient_stake(&id));

    // Cannot unstake below min_stake while active
    assert!(client.try_unstake_oracle(&id, &600_000).is_err());
    // Can unstake excess above min_stake
    assert_eq!(client.unstake_oracle(&id, &400_000), 1_100_000);

    // Authorize sla-vault slasher and slash 500_000 -> drops below min_stake and deactivates
    client.set_authorized_slasher(&slasher, &true);
    assert!(client.is_authorized_slasher(&slasher));

    let slashed = client.slash_oracle(&slasher, &id, &500_000, &recipient);
    assert_eq!(slashed, 500_000);
    assert_eq!(token_client.balance(&recipient), 500_000);
    assert!(!client.is_active(&id));
    assert_eq!(client.get_oracle(&id).slashed_amount, 500_000);

    // Now inactive, owner can unstake remaining 600_000
    assert_eq!(client.unstake_oracle(&id, &600_000), 0);
    assert_eq!(token_client.balance(&owner), 4_500_000);
}
