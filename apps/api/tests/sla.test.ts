import { generateOracleKeypair, signBreachAttestation } from "@slaguard/sdk";
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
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
        provider: Keypair.random().publicKey(),
        client: Keypair.random().publicKey(),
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

  it("enforces Stellar StrKey validation, API key auth, demo gating, and telemetry ingest", async () => {
    srv = await buildServer({
      dbPath: ":memory:",
      apiKey: "secret-test-key",
      enableDemoEndpoints: false,
      seedDemo: true,
    });
    const { app } = srv;

    // Missing API key -> 401
    const unauth = await app.inject({
      method: "POST",
      url: "/api/slas",
      payload: {},
    });
    expect(unauth.statusCode).toBe(401);

    // Invalid Stellar address -> 400
    const badAddr = await app.inject({
      method: "POST",
      url: "/api/slas",
      headers: { "x-api-key": "secret-test-key" },
      payload: {
        title: "Invalid Address SLA",
        provider: "GPROVIDER_NOT_VALID",
        client: Keypair.random().publicKey(),
        oracleId: 1,
        metricType: "CloudUptime",
        thresholdLabel: ">= 99.95%",
        thresholdBps: 9995,
        rebateBpsPerUnit: 500,
        collateralStroops: "10000000",
        durationDays: 30,
      },
    });
    expect(badAddr.statusCode).toBe(400);

    // Demo simulate-breach blocked when enableDemoEndpoints=false -> 403
    const simBlocked = await app.inject({
      method: "POST",
      url: "/api/slas/1/simulate-breach",
      headers: { "x-api-key": "secret-test-key" },
      payload: { breachUnits: 1, observedValue: "9800" },
    });
    expect(simBlocked.statusCode).toBe(403);

    // forceEnd blocked when enableDemoEndpoints=false -> 403
    const forceBlocked = await app.inject({
      method: "POST",
      url: "/api/slas/1/release",
      headers: { "x-api-key": "secret-test-key" },
      payload: { forceEnd: true },
    });
    expect(forceBlocked.statusCode).toBe(403);

    // Telemetry ingest within threshold -> breached: false
    const healthy = await app.inject({
      method: "POST",
      url: "/api/telemetry/ingest",
      headers: { "x-api-key": "secret-test-key" },
      payload: { slaId: 1, observedValue: "9999", breachUnits: 1 },
    });
    expect(healthy.statusCode).toBe(200);
    expect(healthy.json().breached).toBe(false);

    // Telemetry ingest breaching threshold -> breached: true & rebate disbursed
    const breached = await app.inject({
      method: "POST",
      url: "/api/telemetry/ingest",
      headers: { "x-api-key": "secret-test-key" },
      payload: { slaId: 1, observedValue: "9850", breachUnits: 1 },
    });
    expect(breached.statusCode).toBe(200);
    expect(breached.json().breached).toBe(true);
    expect(breached.json().rebate.sla_id).toBe(1);

    // /api/tx/create-sla returns 400 when SLA_VAULT_CONTRACT_ID is unset
    const txNoContract = await app.inject({
      method: "POST",
      url: "/api/tx/create-sla",
      payload: {
        provider: Keypair.random().publicKey(),
        client: Keypair.random().publicKey(),
        oracleId: 1,
        metricType: "CloudUptime",
        thresholdBps: 9995,
        rebateBpsPerUnit: 500,
        collateralStroops: "10000000",
        durationDays: 30,
      },
    });
    expect(txNoContract.statusCode).toBe(400);
  });

  it("blocks sandbox mutations and unsigned relayer attestations in live mode", async () => {
    srv = await buildServer({
      dbPath: ":memory:",
      slaVaultContractId: "CDFLSJKDOFD4UQDGU33TBFKOYXZAUUGIUEZFLEIP7B5XO6YG42S3FJNH",
      enableDemoEndpoints: false,
      seedDemo: false,
    });
    const { app, store, config } = srv;

    const createSla = await app.inject({
      method: "POST",
      url: "/api/slas",
      payload: {},
    });
    expect(createSla.statusCode).toBe(403);

    const createOracle = await app.inject({
      method: "POST",
      url: "/api/oracles",
      payload: {},
    });
    expect(createOracle.statusCode).toBe(403);

    const kp = await generateOracleKeypair();
    store.projectOracleRegistered({
      id: 1,
      name: "Live Oracle",
      category: "CloudUptime",
      pubkey: kp.publicKeyHex,
    });
    const now = Math.floor(Date.now() / 1000);
    store.projectSlaCreated({
      id: 1,
      provider: Keypair.random().publicKey(),
      client: Keypair.random().publicKey(),
      oracleId: 1,
      metricType: "CloudUptime",
      thresholdBps: 9990,
      collateral: "10000000",
      rebateBpsPerUnit: 500,
      startTime: now - 60,
      endTime: now + 86_400,
    });

    const att = await signBreachAttestation(
      {
        domainId: config.domainId,
        slaId: 1n,
        breachUnits: 1,
        observedValue: 9800n,
        nonce: 1n,
        attestedAt: BigInt(now),
      },
      kp.privateKeyHex,
    );

    const attestRes = await app.inject({
      method: "POST",
      url: "/api/slas/1/attest",
      payload: {
        breachUnits: 1,
        observedValue: "9800",
        nonce: 1,
        attestedAt: now,
        signature: att.signature,
      },
    });
    expect(attestRes.statusCode).toBe(503);
    expect(attestRes.json().error).toBe("relayer_not_configured");
    expect(store.getSla(1)?.last_nonce).toBe(0);
    expect(store.listRebates(10).length).toBe(0);
  });

  it("supports oracle key rotation and deactivation in sandbox mode", async () => {
    srv = await buildServer({ dbPath: ":memory:", seedDemo: false });
    const { app, config } = srv;

    const kp1 = await generateOracleKeypair();
    const kp2 = await generateOracleKeypair();
    const oRes = await app.inject({
      method: "POST",
      url: "/api/oracles",
      payload: { name: "Rotatable", category: "CloudUptime", pubkey: kp1.publicKeyHex },
    });
    expect(oRes.statusCode).toBe(201);
    const oracleId = oRes.json().oracle.id as number;

    const sRes = await app.inject({
      method: "POST",
      url: "/api/slas",
      payload: {
        title: "Rotation SLA",
        provider: Keypair.random().publicKey(),
        client: Keypair.random().publicKey(),
        oracleId,
        metricType: "CloudUptime",
        thresholdLabel: ">= 99.9%",
        thresholdBps: 9990,
        rebateBpsPerUnit: 500,
        collateralStroops: "10000000",
        durationDays: 30,
      },
    });
    expect(sRes.statusCode).toBe(201);
    const slaId = sRes.json().sla.id as number;

    const rotRes = await app.inject({
      method: "POST",
      url: `/api/oracles/${oracleId}/rotate-key`,
      payload: { newPubkey: kp2.publicKeyHex },
    });
    expect(rotRes.statusCode).toBe(200);

    const now = Math.floor(Date.now() / 1000);
    const attNew = await signBreachAttestation(
      {
        domainId: config.domainId,
        slaId,
        breachUnits: 1,
        observedValue: 9800n,
        nonce: 1n,
        attestedAt: BigInt(now),
      },
      kp2.privateKeyHex,
    );
    const okRes = await app.inject({
      method: "POST",
      url: `/api/slas/${slaId}/attest`,
      payload: {
        breachUnits: 1,
        observedValue: "9800",
        nonce: 1,
        attestedAt: now,
        signature: attNew.signature,
      },
    });
    expect(okRes.statusCode).toBe(200);

    const deactRes = await app.inject({
      method: "POST",
      url: `/api/oracles/${oracleId}/status`,
      payload: { active: false },
    });
    expect(deactRes.statusCode).toBe(200);

    const att2 = await signBreachAttestation(
      {
        domainId: config.domainId,
        slaId,
        breachUnits: 1,
        observedValue: 9800n,
        nonce: 2n,
        attestedAt: BigInt(now),
      },
      kp2.privateKeyHex,
    );
    const blockedRes = await app.inject({
      method: "POST",
      url: `/api/slas/${slaId}/attest`,
      payload: {
        breachUnits: 1,
        observedValue: "9800",
        nonce: 2,
        attestedAt: now,
        signature: att2.signature,
      },
    });
    expect(blockedRes.statusCode).toBe(400);
    expect(blockedRes.json().error).toBe("oracle_inactive");
  });

  it("persists telemetry probes via GET/POST/DELETE /api/telemetry/probes", async () => {
    srv = await buildServer({ dbPath: ":memory:", seedDemo: true });
    const { app } = srv;

    const createRes = await app.inject({
      method: "POST",
      url: "/api/telemetry/probes",
      payload: { slaId: 1, url: "https://metrics.example.com/sla/1" },
    });
    expect(createRes.statusCode).toBe(201);
    expect(createRes.json().probe.sla_id).toBe(1);

    const listRes = await app.inject({
      method: "GET",
      url: "/api/telemetry/probes",
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().probes).toHaveLength(1);
    expect(listRes.json().probes[0].url).toBe("https://metrics.example.com/sla/1");

    const delRes = await app.inject({
      method: "DELETE",
      url: "/api/telemetry/probes/1",
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);

    const listAfter = await app.inject({
      method: "GET",
      url: "/api/telemetry/probes",
    });
    expect(listAfter.json().probes).toHaveLength(0);
  });
});
