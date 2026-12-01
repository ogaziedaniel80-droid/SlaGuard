#![cfg(test)]

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, BytesN, Env,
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
    token: token::Client<'a>,
    provider: Address,
    sla_client: Address,
    treasury: Address,
    signing_key: SigningKey,
    oracle_pubkey: BytesN<32>,
    domain: BytesN<32>,
}

fn setup() -> Harness<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_700_000_000);

    let admin = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let provider = Address::generate(&env);
    let sla_client = Address::generate(&env);
    let treasury = Address::generate(&env);

    let (token, asset_admin, token_addr) = create_token(&env, &token_admin);
    asset_admin.mint(&provider, &20_000_000);

    let cid = env.register(SlaVaultContract, ());
    let client = SlaVaultContractClient::new(&env, &cid);
    let domain = BytesN::from_array(&env, &[0xCD; 32]);

    // 1% fee (100 bps)
    client.initialize(&admin, &token_addr, &treasury, &100, &domain);

    let signing_key = SigningKey::from_bytes(&[0x33; 32]);
    let oracle_pubkey = BytesN::from_array(&env, &signing_key.verifying_key().to_bytes());

    Harness {
        env,
        client,
        token,
        provider,
        sla_client,
        treasury,
        signing_key,
        oracle_pubkey,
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
        &h.oracle_pubkey,
        &MetricType::CloudUptime,
        &9_990,
        &500,
        &10_000_000,
        &start,
        &end,
    );
    assert_eq!(sla_id, 1);
    assert_eq!(h.client.sla_count(), 1);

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
        &h.oracle_pubkey,
        &MetricType::ColdChainTemp,
        &800,
        &500,
        &5_000_000,
        &start,
        &end,
    );

    let rogue_key = SigningKey::from_bytes(&[0x99; 32]);
    let bad = sign_breach(&h.env, &rogue_key, &h.domain, sla_id, 1, 1200, 1, start + 100);
    h.client.submit_breach_attestation(&bad);
}
