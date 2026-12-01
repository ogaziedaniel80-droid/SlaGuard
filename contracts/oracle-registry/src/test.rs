#![cfg(test)]

use super::*;
use soroban_sdk::{testutils::Address as _, Address, BytesN, Env, String};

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
