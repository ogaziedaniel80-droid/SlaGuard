import * as ed from "@noble/ed25519";
import type {
  BreachAttestationInput,
  OracleKeypair,
  SignedBreachAttestation,
} from "./types.js";

export const ATTESTATION_MAGIC = new TextEncoder().encode("SLAGRD01"); // 8 bytes
export const ATTESTATION_PAYLOAD_LENGTH = 80;
export const STROOPS_PER_USDC = 10_000_000n;

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`Invalid hex string: ${hex}`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Encodes the canonical 80-byte SLA breach attestation payload matching Soroban `sla-vault`:
 * - [0..8]   "SLAGRD01"
 * - [8..40]  domain_id (32 bytes)
 * - [40..48] sla_id (u64 big-endian)
 * - [48..52] breach_units (u32 big-endian)
 * - [52..60] observed_value (i64 big-endian)
 * - [60..68] nonce (u64 big-endian)
 * - [68..76] attested_at (u64 big-endian)
 * - [76..80] reserved zeros
 */
export function encodeAttestationPayload(input: BreachAttestationInput): Uint8Array {
  const domainBytes = hexToBytes(input.domainId);
  if (domainBytes.length !== 32) {
    throw new Error(`domainId must be 32 bytes, got ${domainBytes.length}`);
  }

  const buf = new Uint8Array(ATTESTATION_PAYLOAD_LENGTH);
  const view = new DataView(buf.buffer);

  buf.set(ATTESTATION_MAGIC, 0);
  buf.set(domainBytes, 8);
  view.setBigUint64(40, BigInt(input.slaId), false);
  view.setUint32(48, input.breachUnits >>> 0, false);
  view.setBigInt64(52, BigInt(input.observedValue), false);
  view.setBigUint64(60, BigInt(input.nonce), false);
  view.setBigUint64(68, BigInt(input.attestedAt), false);
  // [76..80] remains 0

  return buf;
}

export async function generateOracleKeypair(): Promise<OracleKeypair> {
  const priv = ed.utils.randomPrivateKey();
  const pub = await ed.getPublicKeyAsync(priv);
  return {
    privateKeyHex: bytesToHex(priv),
    publicKeyHex: bytesToHex(pub),
  };
}

export async function signBreachAttestation(
  input: BreachAttestationInput,
  privateKeyHex: string,
): Promise<SignedBreachAttestation> {
  const privBytes = hexToBytes(privateKeyHex);
  if (privBytes.length !== 32) {
    throw new Error(`privateKeyHex must be 32 bytes, got ${privBytes.length}`);
  }
  const payload = encodeAttestationPayload(input);
  const sig = await ed.signAsync(payload, privBytes);

  return {
    domainId: bytesToHex(hexToBytes(input.domainId)),
    slaId: BigInt(input.slaId).toString(),
    breachUnits: input.breachUnits,
    observedValue: BigInt(input.observedValue).toString(),
    nonce: BigInt(input.nonce).toString(),
    attestedAt: BigInt(input.attestedAt).toString(),
    signature: bytesToHex(sig),
  };
}

export async function verifyBreachAttestation(
  attestation: SignedBreachAttestation,
  oraclePublicKeyHex: string,
): Promise<boolean> {
  try {
    const pubBytes = hexToBytes(oraclePublicKeyHex);
    const sigBytes = hexToBytes(attestation.signature);
    if (pubBytes.length !== 32 || sigBytes.length !== 64) {
      return false;
    }
    const payload = encodeAttestationPayload({
      domainId: attestation.domainId,
      slaId: BigInt(attestation.slaId),
      breachUnits: attestation.breachUnits,
      observedValue: BigInt(attestation.observedValue),
      nonce: BigInt(attestation.nonce),
      attestedAt: BigInt(attestation.attestedAt),
    });
    return await ed.verifyAsync(sigBytes, payload, pubBytes);
  } catch {
    return false;
  }
}

export function calculateProRataRebate(params: {
  collateralStroops: bigint;
  rebatedStroops: bigint;
  breachUnits: number;
  rebateBpsPerUnit: number;
  feeBps: number;
}): { rebate: bigint; fee: bigint; payout: bigint } {
  const raw =
    (params.collateralStroops *
      BigInt(params.breachUnits) *
      BigInt(params.rebateBpsPerUnit)) /
    10_000n;
  const remaining = params.collateralStroops - params.rebatedStroops;
  const rebate = raw < remaining ? raw : remaining > 0n ? remaining : 0n;
  const fee = (rebate * BigInt(params.feeBps)) / 10_000n;
  return { rebate, fee, payout: rebate - fee };
}

export function formatUsdc(stroops: string | number | bigint, decimals = 2): string {
  const n = Number(stroops) / Number(STROOPS_PER_USDC);
  return `$${n.toFixed(decimals)}`;
}
