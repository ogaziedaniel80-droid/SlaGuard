import { generateOracleKeypair, signBreachAttestation } from "@slaguard/sdk";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { decodeSorobanEvent } from "../src/indexer.js";
import { buildServer, type BuiltServer } from "../src/server.js";

describe("SlaGuard API & Telemetry Oracle", () => {
  let srv: BuiltServer | null = null;

  afterEach(async () => {
    if (srv) {
      await srv.app.close();
      srv = null;
    }
  });

  it("verifies Ed25519 breach attestations, rejects replays/forgeries, disburses rebates, and releases collateral", async () => {
    srv = await buildServer({ dbPath: ":memory:" });
    const { app, config } = srv;

    const kp = await generateOracleKeypair();
    const oRes = await app.inject({
      method: "POST",
      url: "/api/oracles",
      payload: {
        name: "Test Telemetry Oracle",
        category: "CloudUptime",
        pubkey: kp.publicKeyHex,
      },
    });
    expect(oRes.statusCode).toBe(201);
    const { oracle } = oRes.json();

    const sRes = await app.inject({
      method: "POST",
      url: "/api/slas",
      payload: {
        title: "Test Cloud 99.9% SLA",
        provider: "GPROVIDER123",
        client: "GCLIENT123",
        oracleId: oracle.id,
        metricType: "CloudUptime",
        thresholdLabel: ">= 99.9%",
        thresholdBps: 9990,
        rebateBpsPerUnit: 500, // 5% per breach unit
        collateralStroops: "10000000",
        durationDays: 30,
      },
    });
    expect(sRes.statusCode).toBe(201);
    const { sla } = sRes.json();

    const now = Math.floor(Date.now() / 1000);
    const validAtt = await signBreachAttestation(
      {
        domainId: config.domainId,
        slaId: sla.id,
        breachUnits: 2,
        observedValue: 9850n,
        nonce: 1n,
        attestedAt: BigInt(now),
      },
      kp.privateKeyHex,
    );

    // 1. Valid attestation -> 10% rebate = 1_000_000 (1% fee = 10_000, payout = 990_000)
    const okRes = await app.inject({
      method: "POST",
      url: `/api/slas/${sla.id}/attest`,
      payload: {
        breachUnits: 2,
        observedValue: "9850",
        nonce: 1,
        attestedAt: now,
        signature: validAtt.signature,
      },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().rebate.payout).toBe("990000");

    // 2. Replay nonce 1 -> 409
    const replay = await app.inject({
      method: "POST",
      url: `/api/slas/${sla.id}/attest`,
      payload: {
        breachUnits: 1,
        observedValue: "9800",
        nonce: 1,
        attestedAt: now,
        signature: validAtt.signature,
      },
    });
    expect(replay.statusCode).toBe(409);

    // 3. Forged signature -> 401
    const otherKp = await generateOracleKeypair();
    const badAtt = await signBreachAttestation(
      {
        domainId: config.domainId,
        slaId: sla.id,
        breachUnits: 1,
        observedValue: 9800n,
        nonce: 2n,
        attestedAt: BigInt(now),
      },
      otherKp.privateKeyHex,
    );
    const badRes = await app.inject({
      method: "POST",
      url: `/api/slas/${sla.id}/attest`,
      payload: {
        breachUnits: 1,
        observedValue: "9800",
        nonce: 2,
        attestedAt: now,
        signature: badAtt.signature,
      },
    });
    expect(badRes.statusCode).toBe(401);

    // 4. Simulate breach on seeded SLA #1
    const simRes = await app.inject({
      method: "POST",
      url: "/api/slas/1/simulate-breach",
      payload: { breachUnits: 1, observedValue: "9890" },
    });
    expect(simRes.statusCode).toBe(200);

    // 5. Release collateral with forceEnd
    const relRes = await app.inject({
      method: "POST",
      url: `/api/slas/${sla.id}/release`,
      payload: { forceEnd: true },
    });
    expect(relRes.statusCode).toBe(200);
    expect(relRes.json().releasedAmountStroops).toBe("9000000");
  });

  it("decodes Soroban XDR ScVal SLA events", () => {
    const t1 = xdr.ScVal.scvSymbol("sla").toXDR("base64");
    const t2 = xdr.ScVal.scvSymbol("rebate").toXDR("base64");
    const t3 = nativeToScVal(1n, { type: "u64" }).toXDR("base64");
    const val = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("payout"),
        val: nativeToScVal(990_000n, { type: "i128" }),
      }),
    ]).toXDR("base64");

    const decoded = decodeSorobanEvent({
      ledger: 6022000,
      contractId: "CDFLSJKDOFD4UQDGU33TBFKOYXZAUUGIUEZFLEIP7B5XO6YG42S3FJNH",
      topic: [t1, t2, t3],
      value: val,
    });
    expect(decoded.eventType).toBe("sla:rebate:1");
    expect(decoded.payload).toEqual({ payout: "990000" });
  });
});
