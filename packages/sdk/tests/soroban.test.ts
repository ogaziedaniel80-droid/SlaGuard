import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { generateOracleKeypair, signBreachAttestation } from "../src/index.js";
import { attestationToScVal, isValidStellarAddress } from "../src/soroban.js";

describe("Soroban ScVal BreachAttestation encoding", () => {
  it("encodes SignedBreachAttestation into alphabetically sorted ScMap", async () => {
    const kp = await generateOracleKeypair();
    const att = await signBreachAttestation(
      {
        domainId: "cd".repeat(32),
        slaId: 1n,
        breachUnits: 2,
        observedValue: 9850n,
        nonce: 1n,
        attestedAt: 1_700_000_100n,
      },
      kp.privateKeyHex,
    );

    const scVal = attestationToScVal(att, 1);
    const entries = scVal.value as unknown as xdr.ScMapEntry[];
    const keys = entries.map((e) => String(e.key.value));
    expect(keys).toEqual([
      "attested_at",
      "breach_units",
      "nonce",
      "observed_value",
      "oracle_signatures",
      "sla_id",
    ]);

    const native = scValToNative(scVal) as Record<string, unknown>;
    expect(native.sla_id).toBe(1n);
    expect(native.breach_units).toBe(2);
    expect(native.observed_value).toBe(9850n);
    expect(Array.isArray(native.oracle_signatures)).toBe(true);
    expect((native.oracle_signatures as Array<Record<string, unknown>>)[0].oracle_id).toBe(1n);
  });

  it("validates Stellar G-addresses and C-contract addresses", () => {
    const validAccount = Keypair.random().publicKey();
    expect(isValidStellarAddress(validAccount)).toBe(true);
    expect(
      isValidStellarAddress("CDFLSJKDOFD4UQDGU33TBFKOYXZAUUGIUEZFLEIP7B5XO6YG42S3FJNH"),
    ).toBe(true);
    expect(
      isValidStellarAddress("GPROVIDERCLOUD1SLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"),
    ).toBe(false);
    expect(isValidStellarAddress("")).toBe(false);
  });
});
