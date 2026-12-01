import { describe, expect, it } from "vitest";
import {
  ATTESTATION_PAYLOAD_LENGTH,
  bytesToHex,
  calculateProRataRebate,
  encodeAttestationPayload,
  generateOracleKeypair,
  signBreachAttestation,
  verifyBreachAttestation,
} from "../src/index.js";

describe("SlaGuard 80-byte attestation codec & rebate math", () => {
  it("encodes the exact deterministic 80-byte test vector matching Soroban sla-vault", () => {
    const domainId = "cd".repeat(32);
    const payload = encodeAttestationPayload({
      domainId,
      slaId: 1n,
      breachUnits: 3,
      observedValue: 9850n,
      nonce: 2n,
      attestedAt: 1_700_001_000n,
    });

    expect(payload.length).toBe(ATTESTATION_PAYLOAD_LENGTH);
    expect(new TextDecoder().decode(payload.slice(0, 8))).toBe("SLAGRD01");
    expect(bytesToHex(payload.slice(8, 40))).toBe(domainId);

    const view = new DataView(payload.buffer);
    expect(view.getBigUint64(40, false)).toBe(1n);
    expect(view.getUint32(48, false)).toBe(3);
    expect(view.getBigInt64(52, false)).toBe(9850n);
    expect(view.getBigUint64(60, false)).toBe(2n);
    expect(view.getBigUint64(68, false)).toBe(1_700_001_000n);
    expect(view.getUint32(76, false)).toBe(0);
  });

  it("signs, verifies, and rejects tampered breach attestations", async () => {
    const kp = await generateOracleKeypair();
    const att = await signBreachAttestation(
      {
        domainId: "ab".repeat(32),
        slaId: 4n,
        breachUnits: 2,
        observedValue: 1200n,
        nonce: 1n,
        attestedAt: 1_700_000_500n,
      },
      kp.privateKeyHex,
    );

    expect(await verifyBreachAttestation(att, kp.publicKeyHex)).toBe(true);
    expect(await verifyBreachAttestation({ ...att, breachUnits: 3 }, kp.publicKeyHex)).toBe(
      false,
    );
  });

  it("computes pro-rata rebate with fee split and remaining collateral cap", () => {
    const res = calculateProRataRebate({
      collateralStroops: 10_000_000n,
      rebatedStroops: 0n,
      breachUnits: 2,
      rebateBpsPerUnit: 500, // 5% per unit = 10%
      feeBps: 100, // 1% protocol fee
    });
    expect(res).toEqual({
      rebate: 1_000_000n,
      fee: 10_000n,
      payout: 990_000n,
    });
  });
});
