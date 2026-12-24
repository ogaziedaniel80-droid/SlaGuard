#![cfg(test)]

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use oracle_registry::{OracleRegistryContract, OracleRegistryContractClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, BytesN, Env, String as SorobanString, Vec,
};

fn create_token<'a>(
    env: &Env,
    admin: &Address,
) -> (token::Client<'a>, token::StellarAssetClient<'a>, Address) {
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let addr = sac.address();
    (
        token::Client::new(env, &addr),
        token::StellarAssetClient::new(env, &addr),
        addr,
    )
}

fn sign_breach_quorum(
    env: &Env,
    signers: &[(&SigningKey, u64)],
    domain: &BytesN<32>,
    sla_id: u64,
    breach_units: u32,
    observed_value: i64,
    nonce: u64,
    attested_at: u64,
) -> BreachAttestation {
    let payload = encode_attestation_payload(
        env,
        domain,
        sla_id,
        breach_units,
        observed_value,
        nonce,
        attested_at,
    );
    let mut raw = [0u8; ATTESTATION_PAYLOAD_LEN];
    payload.copy_into_slice(&mut raw);
    let mut sigs = Vec::new(env);
    for (sk, oracle_id) in signers {
        let sig = sk.sign(&raw);
        sigs.push_back(OracleSignature {
            oracle_id: *oracle_id,
            signature: BytesN::from_array(env, &sig.to_bytes()),
        });
    }
    BreachAttestation {
        sla_id,
        breach_units,
        observed_value,
        nonce,
        attested_at,
        oracle_signatures: sigs,
    }
}

fn sign_breach(
    env: &Env,
    signing_key: &SigningKey,
    oracle_id: u64,
    domain: &BytesN<32>,
    sla_id: u64,
    breach_units: u32,
    observed_value: i64,
    nonce: u64,
    attested_at: u64,
) -> BreachAttestation {
    sign_breach_quorum(
        env,
        &[(signing_key, oracle_id)],
        domain,
        sla_id,
        breach_units,
        observed_value,
        nonce,
        attested_at,
    )
}

struct Harness<'a> {
    env: Env,
    client: SlaVaultContractClient<'a>,
    registry: OracleRegistryContractClient<'a>,
    token: token::Client<'a>,
    admin: Address,
    #[allow(dead_code)]
    oracle_owner: Address,
    provider: Address,
    sla_client: Address,
    treasury: Address,
    signing_key: SigningKey,
    oracle_id: u64,
    domain: BytesN<32>,
}

fn setup() -> Harness<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_700_000_000);

    let admin = Address::generate(&env);
    let oracle_owner = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let provider = Address::generate(&env);
    let sla_client = Address::generate(&env);
    let treasury = Address::generate(&env);

    let (token, asset_admin, token_addr) = create_token(&env, &token_admin);
    asset_admin.mint(&provider, &20_000_000);

    let reg_cid = env.register(OracleRegistryContract, ());
    let registry = OracleRegistryContractClient::new(&env, &reg_cid);
    registry.initialize(&admin);

    let signing_key = SigningKey::from_bytes(&[0x33; 32]);
    let oracle_pubkey = BytesN::from_array(&env, &signing_key.verifying_key().to_bytes());
    let oracle_id = registry.register_oracle(
        &oracle_owner,
        &SorobanString::from_str(&env, "ChainPulse"),
        &SorobanString::from_str(&env, "CloudUptime"),
        &oracle_pubkey,
    );

    let cid = env.register(SlaVaultContract, ());
    let client = SlaVaultContractClient::new(&env, &cid);
    let domain = BytesN::from_array(&env, &[0xCD; 32]);

    // 1% fee (100 bps)
    client.initialize(&admin, &token_addr, &treasury, &reg_cid, &100, &domain);

    Harness {
        env,
        client,
        registry,
        token,
        admin,
        oracle_owner,
        provider,
        sla_client,
        treasury,
        signing_key,
        oracle_id,
        domain,
    }
}

#[test]
fn test_deterministic_80_byte_attestation_vector() {
    let env = Env::default();
    let domain = BytesN::from_array(&env, &[0xCD; 32]);
    let payload = encode_attestation_payload(&env, &domain, 1, 3, 9850, 2, 1_700_001_000);
    assert_eq!(payload.len(), 80);

    let mut raw = [0u8; 80];
    payload.copy_into_slice(&mut raw);
    assert_eq!(&raw[0..8], b"SLAGRD01");
    assert_eq!(&raw[8..40], &[0xCD; 32]);
    assert_eq!(&raw[40..48], &1u64.to_be_bytes());
    assert_eq!(&raw[48..52], &3u32.to_be_bytes());
    assert_eq!(&raw[52..60], &9850i64.to_be_bytes());
    assert_eq!(&raw[60..68], &2u64.to_be_bytes());
    assert_eq!(&raw[68..76], &1_700_001_000u64.to_be_bytes());
    assert_eq!(&raw[76..80], &[0u8; 4]);
}

#[test]
fn test_sla_breach_rebate_cap_and_collateral_release() {
    let h = setup();
    let start = 1_700_000_000u64;
    let end = start + 86_400;

    // 10_000_000 collateral, 500 bps (5%) rebate per breach unit
    let oracles = Vec::from_array(&h.env, [h.oracle_id]);
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &1,
        &MetricType::CloudUptime,
        &9_990,
        &500,
        &10_000_000,
        &0,
        &start,
        &end,
    );
    assert_eq!(sla_id, 1);
    assert_eq!(h.client.sla_count(), 1);

    // Advance ledger past attested_at
    h.env.ledger().with_mut(|l| l.timestamp = start + 3_600);

    // 2 breach units -> 10% = 1_000_000 rebate -> fee = 10_000, payout = 990_000
    let att1 = sign_breach(
        &h.env,
        &h.signing_key,
        h.oracle_id,
        &h.domain,
        sla_id,
        2,
        9_850,
        1,
        start + 3_600,
    );
    let payout1 = h.client.submit_breach_attestation(&att1);
    assert_eq!(payout1, 990_000);
    assert_eq!(h.token.balance(&h.sla_client), 990_000);
    assert_eq!(h.token.balance(&h.treasury), 10_000);
    assert_eq!(h.client.remaining_collateral(&sla_id), 9_000_000);

    // Replay nonce 1 rejected
    assert!(h.client.try_submit_breach_attestation(&att1).is_err());

    // Early collateral release before end_time + 24h grace rejected
    assert!(h.client.try_release_collateral(&sla_id).is_err());

    // Advance past reporting grace window and release remaining collateral
    h.env.ledger().with_mut(|l| l.timestamp = end + 86_400);
    let released = h.client.release_collateral(&sla_id);
    assert_eq!(released, 9_000_000);
    assert_eq!(h.client.get_sla(&sla_id).status, SlaStatus::Settled);
}

#[test]
#[should_panic]
fn test_invalid_oracle_signature_panics() {
    let h = setup();
    let start = 1_700_000_000u64;
    let end = start + 86_400;
    let oracles = Vec::from_array(&h.env, [h.oracle_id]);
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &1,
        &MetricType::ColdChainTemp,
        &800,
        &500,
        &5_000_000,
        &0,
        &start,
        &end,
    );

    h.env.ledger().with_mut(|l| l.timestamp = start + 100);
    let rogue_key = SigningKey::from_bytes(&[0x99; 32]);
    let bad = sign_breach(
        &h.env,
        &rogue_key,
        h.oracle_id,
        &h.domain,
        sla_id,
        1,
        1200,
        1,
        start + 100,
    );
    h.client.submit_breach_attestation(&bad);
}

#[test]
fn test_oracle_rotation_and_deactivation() {
    let h = setup();
    let start = 1_700_000_000u64;
    let end = start + 86_400;
    let oracles = Vec::from_array(&h.env, [h.oracle_id]);
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &1,
        &MetricType::CloudUptime,
        &9_990,
        &500,
        &10_000_000,
        &0,
        &start,
        &end,
    );

    // Rotate oracle key in oracle-registry; new key should work immediately on existing SLA
    let rotated_key = SigningKey::from_bytes(&[0x44; 32]);
    let rotated_pub = BytesN::from_array(&h.env, &rotated_key.verifying_key().to_bytes());
    h.registry.rotate_pubkey(&h.oracle_id, &rotated_pub);

    h.env.ledger().with_mut(|l| l.timestamp = start + 100);
    let att = sign_breach(
        &h.env,
        &rotated_key,
        h.oracle_id,
        &h.domain,
        sla_id,
        1,
        9_800,
        1,
        start + 100,
    );
    let payout = h.client.submit_breach_attestation(&att);
    assert_eq!(payout, 495_000);

    // Deactivate oracle -> attestations and new SLAs are rejected
    h.registry.set_oracle_status(&h.admin, &h.oracle_id, &false);
    let att2 = sign_breach(
        &h.env,
        &rotated_key,
        h.oracle_id,
        &h.domain,
        sla_id,
        1,
        9_800,
        2,
        start + 100,
    );
    assert_eq!(
        h.client.try_submit_breach_attestation(&att2),
        Err(Ok(SlaError::OracleInactive))
    );
    assert_eq!(
        h.client.try_create_sla(
            &h.provider,
            &h.sla_client,
            &oracles,
            &1,
            &MetricType::CloudUptime,
            &9_990,
            &500,
            &1_000_000,
            &0,
            &start,
            &end,
        ),
        Err(Ok(SlaError::OracleInactive))
    );
}

#[test]
fn test_threshold_future_and_exhausted_guards() {
    let h = setup();
    let start = 1_700_000_000u64;
    let end = start + 86_400;
    let oracles = Vec::from_array(&h.env, [h.oracle_id]);
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &1,
        &MetricType::CloudUptime,
        &9_990,
        &5_000, // 50% per breach unit
        &10_000_000,
        &0,
        &start,
        &end,
    );

    // Future attestation rejected
    let future_att = sign_breach(
        &h.env,
        &h.signing_key,
        h.oracle_id,
        &h.domain,
        sla_id,
        1,
        9_800,
        1,
        start + 500,
    );
    assert_eq!(
        h.client.try_submit_breach_attestation(&future_att),
        Err(Ok(SlaError::FutureAttestation))
    );

    // Non-breaching observed value rejected (CloudUptime >= 9990)
    h.env.ledger().with_mut(|l| l.timestamp = start + 500);
    let ok_metric = sign_breach(
        &h.env,
        &h.signing_key,
        h.oracle_id,
        &h.domain,
        sla_id,
        1,
        9_995,
        1,
        start + 500,
    );
    assert_eq!(
        h.client.try_submit_breach_attestation(&ok_metric),
        Err(Ok(SlaError::ThresholdNotBreached))
    );

    // Exhaust collateral with 2 breach units (100% of collateral)
    let full_breach = sign_breach(
        &h.env,
        &h.signing_key,
        h.oracle_id,
        &h.domain,
        sla_id,
        2,
        9_500,
        1,
        start + 500,
    );
    assert_eq!(h.client.submit_breach_attestation(&full_breach), 9_900_000);
    assert_eq!(h.client.remaining_collateral(&sla_id), 0);

    // Subsequent attestation rejected with CollateralExhausted (nonce not incremented)
    let extra = sign_breach(
        &h.env,
        &h.signing_key,
        h.oracle_id,
        &h.domain,
        sla_id,
        1,
        9_500,
        2,
        start + 500,
    );
    assert_eq!(
        h.client.try_submit_breach_attestation(&extra),
        Err(Ok(SlaError::CollateralExhausted))
    );
}

#[test]
fn test_cancel_sla_and_admin_controls() {
    let h = setup();
    let start = 1_700_001_000u64;
    let end = start + 86_400;
    let oracles = Vec::from_array(&h.env, [h.oracle_id]);
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &1,
        &MetricType::FreightDelivery,
        &2400,
        &500,
        &5_000_000,
        &0,
        &start,
        &end,
    );

    // Cancel before start_time refunds full collateral
    let refund = h.client.cancel_sla(&sla_id);
    assert_eq!(refund, 5_000_000);
    assert_eq!(h.client.get_sla(&sla_id).status, SlaStatus::Cancelled);

    // Cannot cancel an SLA after start_time
    let sla2 = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &1,
        &MetricType::FreightDelivery,
        &2400,
        &500,
        &5_000_000,
        &0,
        &start,
        &end,
    );
    h.env.ledger().with_mut(|l| l.timestamp = start);
    assert_eq!(h.client.try_cancel_sla(&sla2), Err(Ok(SlaError::SlaAlreadyStarted)));

    // Pause blocks create_sla and submit_breach_attestation
    h.client.set_paused(&true);
    assert_eq!(
        h.client.try_create_sla(
            &h.provider,
            &h.sla_client,
            &oracles,
            &1,
            &MetricType::CloudUptime,
            &9990,
            &500,
            &1_000_000,
            &0,
            &start,
            &end,
        ),
        Err(Ok(SlaError::ContractPaused))
    );
    h.client.set_paused(&false);

    // Update config & admin
    let new_treasury = Address::generate(&h.env);
    let new_admin = Address::generate(&h.env);
    h.client.update_config(&Some(new_treasury.clone()), &Some(250), &None);
    let cfg = h.client.get_config();
    assert_eq!(cfg.treasury, new_treasury);
    assert_eq!(cfg.fee_bps, 250);

    h.client.set_admin(&new_admin);
    assert_eq!(h.client.get_config().admin, new_admin);
}

#[test]
fn test_quorum_2_of_3_and_reject_duplicate_or_insufficient() {
    let h = setup();
    let sk2 = SigningKey::from_bytes(&[0x55; 32]);
    let sk3 = SigningKey::from_bytes(&[0x66; 32]);
    let o2 = h.registry.register_oracle(
        &h.oracle_owner,
        &SorobanString::from_str(&h.env, "Oracle2"),
        &SorobanString::from_str(&h.env, "CloudUptime"),
        &BytesN::from_array(&h.env, &sk2.verifying_key().to_bytes()),
    );
    let o3 = h.registry.register_oracle(
        &h.oracle_owner,
        &SorobanString::from_str(&h.env, "Oracle3"),
        &SorobanString::from_str(&h.env, "CloudUptime"),
        &BytesN::from_array(&h.env, &sk3.verifying_key().to_bytes()),
    );

    let start = 1_700_000_000u64;
    let end = start + 86_400;
    let oracles = Vec::from_array(&h.env, [h.oracle_id, o2, o3]);

    // Quorum 0 or > len rejected
    assert_eq!(
        h.client.try_create_sla(
            &h.provider,
            &h.sla_client,
            &oracles,
            &4,
            &MetricType::CloudUptime,
            &9990,
            &500,
            &10_000_000,
            &0,
            &start,
            &end,
        ),
        Err(Ok(SlaError::InvalidQuorum))
    );

    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &2,
        &MetricType::CustomAbove, // e.g. p99 latency > 250ms
        &250,
        &500,
        &10_000_000,
        &0,
        &start,
        &end,
    );

    h.env.ledger().with_mut(|l| l.timestamp = start + 600);

    // Single signature rejected (InsufficientQuorum)
    let single = sign_breach(&h.env, &h.signing_key, h.oracle_id, &h.domain, sla_id, 1, 410, 1, start + 600);
    assert_eq!(
        h.client.try_submit_breach_attestation(&single),
        Err(Ok(SlaError::InsufficientQuorum))
    );

    // Duplicate oracle signature rejected
    let dup = sign_breach_quorum(
        &h.env,
        &[(&h.signing_key, h.oracle_id), (&h.signing_key, h.oracle_id)],
        &h.domain,
        sla_id,
        1,
        410,
        1,
        start + 600,
    );
    assert_eq!(
        h.client.try_submit_breach_attestation(&dup),
        Err(Ok(SlaError::DuplicateOracle))
    );

    // Valid 2-of-3 quorum succeeds
    let valid = sign_breach_quorum(
        &h.env,
        &[(&h.signing_key, h.oracle_id), (&sk3, o3)],
        &h.domain,
        sla_id,
        1,
        410,
        1,
        start + 600,
    );
    assert_eq!(h.client.submit_breach_attestation(&valid), 495_000);
}

#[test]
fn test_dispute_window_finalize_and_challenge_with_slashing() {
    let h = setup();
    let token_admin = Address::generate(&h.env);
    let (stake_token, stake_minter, stake_addr) = create_token(&h.env, &token_admin);
    stake_minter.mint(&h.oracle_owner, &2_000_000);

    h.registry.configure_staking(&stake_addr, &500_000);
    h.registry
        .set_authorized_slasher(&h.client.address, &true);
    h.registry.stake_oracle(&h.oracle_id, &1_000_000);

    let start = 1_700_000_000u64;
    let end = start + 86_400;
    let oracles = Vec::from_array(&h.env, [h.oracle_id]);
    let dispute_window = 3_600u64;

    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &1,
        &MetricType::CustomBelow, // e.g. throughput < 1000 req/s
        &1_000,
        &1_000, // 10%
        &10_000_000,
        &dispute_window,
        &start,
        &end,
    );

    h.env.ledger().with_mut(|l| l.timestamp = start + 500);
    let att1 = sign_breach(&h.env, &h.signing_key, h.oracle_id, &h.domain, sla_id, 1, 750, 1, start + 500);
    let proposed = h.client.submit_breach_attestation(&att1);
    assert_eq!(proposed, 990_000);
    // Not disbursed yet!
    assert_eq!(h.token.balance(&h.sla_client), 0);
    assert_eq!(h.client.remaining_collateral(&sla_id), 9_000_000);
    assert_eq!(h.client.rebate_count(), 1);

    // Cannot finalize before unlock_at
    assert_eq!(
        h.client.try_finalize_rebate(&1),
        Err(Ok(SlaError::DisputeWindowActive))
    );

    // Advance past dispute window and finalize
    h.env
        .ledger()
        .with_mut(|l| l.timestamp = start + 500 + dispute_window);
    assert_eq!(h.client.finalize_rebate(&1), 990_000);
    assert_eq!(h.token.balance(&h.sla_client), 990_000);

    // Second breach is challenged by provider and rejected + oracle slashed
    let att2 = sign_breach(&h.env, &h.signing_key, h.oracle_id, &h.domain, sla_id, 1, 700, 2, start + 500 + dispute_window);
    h.client.submit_breach_attestation(&att2);
    assert_eq!(h.client.remaining_collateral(&sla_id), 8_000_000);

    let reason = BytesN::from_array(&h.env, &[0xAB; 32]);
    h.client.challenge_rebate(&2, &reason);

    // Cannot release collateral while dispute is active
    h.env.ledger().with_mut(|l| l.timestamp = end + 86_400);
    assert_eq!(
        h.client.try_release_collateral(&sla_id),
        Err(Ok(SlaError::PendingRebatesExist))
    );

    // Admin resolves dispute against oracle and slashes 600_000 to provider
    h.client.resolve_dispute(&2, &false, &600_000);
    assert_eq!(h.client.remaining_collateral(&sla_id), 9_000_000);
    assert_eq!(stake_token.balance(&h.provider), 600_000);
    assert!(!h.registry.is_active(&h.oracle_id));

    // Now provider can release remaining 9_000_000
    assert_eq!(h.client.release_collateral(&sla_id), 9_000_000);
}

mod mock_yield {
    use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env};

    #[contracttype]
    #[derive(Clone)]
    enum Key {
        Token,
        TotalShares,
        TotalAssets,
    }

    #[contract]
    pub struct MockYieldVault;

    #[contractimpl]
    impl MockYieldVault {
        pub fn init(env: Env, token: Address) {
            env.storage().instance().set(&Key::Token, &token);
            env.storage().instance().set(&Key::TotalShares, &0i128);
            env.storage().instance().set(&Key::TotalAssets, &0i128);
        }

        pub fn deposit(env: Env, from: Address, amount: i128) -> i128 {
            from.require_auth();
            let token_addr: Address = env.storage().instance().get(&Key::Token).unwrap();
            let tc = token::Client::new(&env, &token_addr);
            tc.transfer(&from, &env.current_contract_address(), &amount);

            let total_shares: i128 = env.storage().instance().get(&Key::TotalShares).unwrap_or(0);
            let total_assets: i128 = env.storage().instance().get(&Key::TotalAssets).unwrap_or(0);
            let shares = if total_shares == 0 || total_assets == 0 {
                amount
            } else {
                amount * total_shares / total_assets
            };
            env.storage()
                .instance()
                .set(&Key::TotalShares, &(total_shares + shares));
            env.storage()
                .instance()
                .set(&Key::TotalAssets, &(total_assets + amount));
            shares
        }

        pub fn withdraw(env: Env, to: Address, shares: i128) -> i128 {
            let token_addr: Address = env.storage().instance().get(&Key::Token).unwrap();
            let total_shares: i128 = env.storage().instance().get(&Key::TotalShares).unwrap();
            let total_assets: i128 = env.storage().instance().get(&Key::TotalAssets).unwrap();
            let assets = shares * total_assets / total_shares;

            env.storage()
                .instance()
                .set(&Key::TotalShares, &(total_shares - shares));
            env.storage()
                .instance()
                .set(&Key::TotalAssets, &(total_assets - assets));

            let tc = token::Client::new(&env, &token_addr);
            tc.transfer(&env.current_contract_address(), &to, &assets);
            assets
        }

        pub fn preview_redeem(env: Env, shares: i128) -> i128 {
            let total_shares: i128 = env.storage().instance().get(&Key::TotalShares).unwrap_or(0);
            let total_assets: i128 = env.storage().instance().get(&Key::TotalAssets).unwrap_or(0);
            if total_shares == 0 {
                return 0;
            }
            shares * total_assets / total_shares
        }

        pub fn accrue_yield(env: Env, yield_amount: i128) {
            let total_assets: i128 = env.storage().instance().get(&Key::TotalAssets).unwrap_or(0);
            env.storage()
                .instance()
                .set(&Key::TotalAssets, &(total_assets + yield_amount));
        }
    }
}

mod mock_factoring {
    use crate::{SlaSummary, SlaVaultContractClient};
    use soroban_sdk::{contract, contractimpl, Address, Env};

    #[contract]
    pub struct MockFactoringProtocol;

    #[contractimpl]
    impl MockFactoringProtocol {
        pub fn check_invoice_backing(env: Env, vault: Address, sla_id: u64) -> (bool, i128) {
            let client = SlaVaultContractClient::new(&env, &vault);
            let healthy = client.is_sla_healthy(&sla_id);
            let summary: SlaSummary = client.get_sla_summary(&sla_id);
            (healthy, summary.available_collateral)
        }
    }
}

#[test]
fn test_yield_bearing_collateral_and_provider_yield_release() {
    let h = setup();
    let token_admin = Address::generate(&h.env);
    let (y_token, y_minter, y_token_addr) = create_token(&h.env, &token_admin);
    y_minter.mint(&h.provider, &10_000_000);

    // Re-initialize a fresh vault configured with MockYieldVault
    let yv_cid = h.env.register(mock_yield::MockYieldVault, ());
    let yv = mock_yield::MockYieldVaultClient::new(&h.env, &yv_cid);
    yv.init(&y_token_addr);

    let vault_cid = h.env.register(SlaVaultContract, ());
    let vault = SlaVaultContractClient::new(&h.env, &vault_cid);
    vault.initialize(
        &h.admin,
        &y_token_addr,
        &h.treasury,
        &h.registry.address,
        &100,
        &h.domain,
    );
    vault.set_yield_vault(&Some(yv_cid.clone()));

    let start = 1_700_000_000u64;
    let end = start + 86_400;
    let oracles = Vec::from_array(&h.env, [h.oracle_id]);
    let sla_id = vault.create_sla(
        &h.provider,
        &h.sla_client,
        &oracles,
        &1,
        &MetricType::CloudUptime,
        &9_990,
        &1_000, // 10%
        &10_000_000,
        &0,
        &start,
        &end,
    );
    assert_eq!(vault.get_sla(&sla_id).yield_shares, 10_000_000);

    // Simulate 10% yield accrual (1_000_000) in the yield vault
    y_minter.mint(&yv_cid, &1_000_000);
    yv.accrue_yield(&1_000_000);
    assert_eq!(vault.preview_sla_value(&sla_id), 11_000_000);

    // 1 breach unit -> 1_000_000 rebate (990_000 client, 10_000 treasury)
    h.env.ledger().with_mut(|l| l.timestamp = start + 500);
    let att = sign_breach(&h.env, &h.signing_key, h.oracle_id, &h.domain, sla_id, 1, 9_800, 1, start + 500);
    assert_eq!(vault.submit_breach_attestation(&att), 990_000);
    assert_eq!(y_token.balance(&h.sla_client), 990_000);

    // Release remaining collateral + accrued yield to provider
    h.env.ledger().with_mut(|l| l.timestamp = end + 86_400);
    let released = vault.release_collateral(&sla_id);
    // Provider gets remaining principal (9M) + yield (~1M) = ~10M
    assert!(released >= 9_999_999 && released <= 10_000_000);
    assert_eq!(y_token.balance(&h.provider), released);
}

#[test]
fn test_composable_downstream_contract_integration() {
    let h = setup();
    let factoring_cid = h.env.register(mock_factoring::MockFactoringProtocol, ());
    let factoring = mock_factoring::MockFactoringProtocolClient::new(&h.env, &factoring_cid);

    let start = 1_700_000_000u64;
    let end = start + 86_400;
    let oracles = Vec::from_array(&h.env, [h.oracle_id]);

    // Downstream factoring contract acts as the SLA beneficiary (client)
    let sla_id = h.client.create_sla(
        &h.provider,
        &factoring_cid,
        &oracles,
        &1,
        &MetricType::CloudUptime,
        &9_990,
        &500,
        &10_000_000,
        &0,
        &start,
        &end,
    );

    let (healthy, avail) = factoring.check_invoice_backing(&h.client.address, &sla_id);
    assert!(healthy);
    assert_eq!(avail, 10_000_000);

    h.env.ledger().with_mut(|l| l.timestamp = start + 100);
    let att = sign_breach(&h.env, &h.signing_key, h.oracle_id, &h.domain, sla_id, 1, 9_800, 1, start + 100);
    h.client.submit_breach_attestation(&att);

    // Downstream contract directly received the Soroban-to-Soroban USDC payout
    assert_eq!(h.token.balance(&factoring_cid), 495_000);
    let (_, avail_after) = factoring.check_invoice_backing(&h.client.address, &sla_id);
    assert_eq!(avail_after, 9_500_000);
}
