#![cfg(test)]

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use oracle_registry::{OracleRegistryContract, OracleRegistryContractClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, BytesN, Env, String as SorobanString,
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

fn sign_breach(
    env: &Env,
    signing_key: &SigningKey,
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
    let sig = signing_key.sign(&raw);
    BreachAttestation {
        sla_id,
        breach_units,
        observed_value,
        nonce,
        attested_at,
        signature: BytesN::from_array(env, &sig.to_bytes()),
    }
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
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &h.oracle_id,
        &MetricType::CloudUptime,
        &9_990,
        &500,
        &10_000_000,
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
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &h.oracle_id,
        &MetricType::ColdChainTemp,
        &800,
        &500,
        &5_000_000,
        &start,
        &end,
    );

    h.env.ledger().with_mut(|l| l.timestamp = start + 100);
    let rogue_key = SigningKey::from_bytes(&[0x99; 32]);
    let bad = sign_breach(&h.env, &rogue_key, &h.domain, sla_id, 1, 1200, 1, start + 100);
    h.client.submit_breach_attestation(&bad);
}

#[test]
fn test_oracle_rotation_and_deactivation() {
    let h = setup();
    let start = 1_700_000_000u64;
    let end = start + 86_400;
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &h.oracle_id,
        &MetricType::CloudUptime,
        &9_990,
        &500,
        &10_000_000,
        &start,
        &end,
    );

    // Rotate oracle key in oracle-registry; new key should work immediately on existing SLA
    let rotated_key = SigningKey::from_bytes(&[0x44; 32]);
    let rotated_pub = BytesN::from_array(&h.env, &rotated_key.verifying_key().to_bytes());
    h.registry.rotate_pubkey(&h.oracle_id, &rotated_pub);

    h.env.ledger().with_mut(|l| l.timestamp = start + 100);
    let att = sign_breach(&h.env, &rotated_key, &h.domain, sla_id, 1, 9_800, 1, start + 100);
    let payout = h.client.submit_breach_attestation(&att);
    assert_eq!(payout, 495_000);

    // Deactivate oracle -> attestations and new SLAs are rejected
    h.registry.set_oracle_status(&h.admin, &h.oracle_id, &false);
    let att2 = sign_breach(&h.env, &rotated_key, &h.domain, sla_id, 1, 9_800, 2, start + 100);
    assert_eq!(
        h.client.try_submit_breach_attestation(&att2),
        Err(Ok(SlaError::OracleInactive))
    );
    assert_eq!(
        h.client.try_create_sla(
            &h.provider,
            &h.sla_client,
            &h.oracle_id,
            &MetricType::CloudUptime,
            &9_990,
            &500,
            &1_000_000,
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
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &h.oracle_id,
        &MetricType::CloudUptime,
        &9_990,
        &5_000, // 50% per breach unit
        &10_000_000,
        &start,
        &end,
    );

    // Future attestation rejected
    let future_att = sign_breach(&h.env, &h.signing_key, &h.domain, sla_id, 1, 9_800, 1, start + 500);
    assert_eq!(
        h.client.try_submit_breach_attestation(&future_att),
        Err(Ok(SlaError::FutureAttestation))
    );

    // Non-breaching observed value rejected (CloudUptime >= 9990)
    h.env.ledger().with_mut(|l| l.timestamp = start + 500);
    let ok_metric = sign_breach(&h.env, &h.signing_key, &h.domain, sla_id, 1, 9_995, 1, start + 500);
    assert_eq!(
        h.client.try_submit_breach_attestation(&ok_metric),
        Err(Ok(SlaError::ThresholdNotBreached))
    );

    // Exhaust collateral with 2 breach units (100% of collateral)
    let full_breach = sign_breach(&h.env, &h.signing_key, &h.domain, sla_id, 2, 9_500, 1, start + 500);
    assert_eq!(h.client.submit_breach_attestation(&full_breach), 9_900_000);
    assert_eq!(h.client.remaining_collateral(&sla_id), 0);

    // Subsequent attestation rejected with CollateralExhausted (nonce not incremented)
    let extra = sign_breach(&h.env, &h.signing_key, &h.domain, sla_id, 1, 9_500, 2, start + 500);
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
    let sla_id = h.client.create_sla(
        &h.provider,
        &h.sla_client,
        &h.oracle_id,
        &MetricType::FreightDelivery,
        &2400,
        &500,
        &5_000_000,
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
        &h.oracle_id,
        &MetricType::FreightDelivery,
        &2400,
        &500,
        &5_000_000,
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
            &h.oracle_id,
            &MetricType::CloudUptime,
            &9990,
            &500,
            &1_000_000,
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
