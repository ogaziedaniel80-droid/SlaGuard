use soroban_sdk::{Bytes, BytesN, Env};

pub const ATTESTATION_MAGIC: [u8; 8] = *b"SLAGRD01";
pub const ATTESTATION_PAYLOAD_LEN: usize = 80;

/// Encodes the canonical 80-byte SLA breach attestation payload:
/// - [0..8]   magic "SLAGRD01"
/// - [8..40]  domain_id (32 bytes)
/// - [40..48] sla_id (u64 big-endian)
/// - [48..52] breach_units (u32 big-endian)
/// - [52..60] observed_value (i64 big-endian)
/// - [60..68] nonce (u64 big-endian)
/// - [68..76] attested_at (u64 big-endian)
/// - [76..80] reserved zeros
pub fn encode_attestation_payload(
    env: &Env,
    domain_id: &BytesN<32>,
    sla_id: u64,
    breach_units: u32,
    observed_value: i64,
    nonce: u64,
    attested_at: u64,
) -> Bytes {
    let mut buf = [0u8; ATTESTATION_PAYLOAD_LEN];
    buf[0..8].copy_from_slice(&ATTESTATION_MAGIC);
    buf[8..40].copy_from_slice(&domain_id.to_array());
    buf[40..48].copy_from_slice(&sla_id.to_be_bytes());
    buf[48..52].copy_from_slice(&breach_units.to_be_bytes());
    buf[52..60].copy_from_slice(&observed_value.to_be_bytes());
    buf[60..68].copy_from_slice(&nonce.to_be_bytes());
    buf[68..76].copy_from_slice(&attested_at.to_be_bytes());
    Bytes::from_slice(env, &buf)
}

pub fn verify_attestation_signature(
    env: &Env,
    domain_id: &BytesN<32>,
    oracle_pubkey: &BytesN<32>,
    sla_id: u64,
    breach_units: u32,
    observed_value: i64,
    nonce: u64,
    attested_at: u64,
    signature: &BytesN<64>,
) {
    let payload = encode_attestation_payload(
        env,
        domain_id,
        sla_id,
        breach_units,
        observed_value,
        nonce,
        attested_at,
    );
    env.crypto()
        .ed25519_verify(oracle_pubkey, &payload, signature);
}
