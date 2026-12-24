import crypto from "node:crypto";
import {
  calculateProRataRebate,
  signBreachAttestation,
  verifyBreachAttestation,
  type SignedBreachAttestation,
} from "@slaguard/sdk";
import {
  buildCancelSlaTx,
  buildChallengeRebateTx,
  buildCreateSlaTx,
  buildFinalizeRebateTx,
  buildRegisterOracleTx,
  buildReleaseCollateralTx,
  buildRotateOracleKeyTx,
  buildSetOracleStatusTx,
  buildStakeOracleTx,
  buildSubmitBreachTx,
  buildTopUpCollateralTx,
  isValidStellarAddress,
  submitSignedTx,
} from "@slaguard/sdk/soroban";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  dispatchErpCreditNote,
  queryDatadogMetric,
  queryPrometheusMetric,
  verifyHmacSignature,
} from "../adapters/telemetryAdapters.js";
import type { AppConfig } from "../config.js";
import type { SlaRow, SlaStore } from "../db.js";
import type { SorobanIndexer } from "../indexer.js";
import { TelemetryOracleWorker, isThresholdBreached } from "../telemetry.js";

const StellarAddressSchema = z
  .string()
  .refine(isValidStellarAddress, { message: "Invalid Stellar address" });

const MetricTypeSchema = z.enum([
  "CloudUptime",
  "FreightDelivery",
  "ColdChainTemp",
  "CustomBelow",
  "CustomAbove",
]);
const METRIC_TYPE_INDEX: Record<z.infer<typeof MetricTypeSchema>, number> = {
  CloudUptime: 0,
  FreightDelivery: 1,
  ColdChainTemp: 2,
  CustomBelow: 3,
  CustomAbove: 4,
};

const CreateOracleSchema = z.object({
  name: z.string().min(2).max(80),
  category: z.string().min(2).max(40),
  pubkey: z.string().regex(/^[0-9a-fA-F]{64}$/),
});

const RotateOracleKeySchema = z.object({
  newPubkey: z.string().regex(/^[0-9a-fA-F]{64}$/),
});

const SetOracleStatusSchema = z.object({
  active: z.boolean(),
});

const CreateSlaSchema = z.object({
  title: z.string().min(3).max(120),
  provider: StellarAddressSchema,
  client: StellarAddressSchema,
  oracleId: z.number().int().positive(),
  metricType: MetricTypeSchema,
  thresholdLabel: z.string().min(2).max(80),
  thresholdBps: z.number().int().positive().default(9990),
  rebateBpsPerUnit: z.number().int().min(1).max(10_000),
  collateralStroops: z.string().regex(/^\d+$/),
  startTime: z.number().int().positive().optional(),
  durationDays: z.number().int().min(1).max(365).default(30),
});

const TopUpSchema = z.object({
  amountStroops: z.string().regex(/^\d+$/),
});

const AttestSchema = z.object({
  breachUnits: z.number().int().positive(),
  observedValue: z.string().regex(/^-?\d+$/),
  nonce: z.number().int().positive(),
  attestedAt: z.number().int().positive(),
  signature: z.string().regex(/^[0-9a-fA-F]{128}$/),
});

const SimulateBreachSchema = z.object({
  breachUnits: z.number().int().min(1).max(20).default(1),
  observedValue: z.string().regex(/^-?\d+$/).default("9850"),
});

const TelemetryIngestSchema = z.object({
  slaId: z.number().int().positive(),
  observedValue: z.string().regex(/^-?\d+$/),
  breachUnits: z.number().int().min(1).max(100).default(1),
});

const TelemetryProbeSchema = z.object({
  slaId: z.number().int().positive(),
  url: z
    .string()
    .url()
    .refine((u) => u.startsWith("http://") || u.startsWith("https://"), {
      message: "Probe URL must use http:// or https://",
    }),
});

const TxCreateSlaSchema = z.object({
  provider: StellarAddressSchema,
  client: StellarAddressSchema,
  oracleId: z.number().int().positive().optional(),
  oracleIds: z.array(z.number().int().positive()).min(1).max(5).optional(),
  quorum: z.number().int().min(1).max(5).default(1),
  disputeWindowSecs: z.number().int().min(0).max(7 * 86_400).default(0),
  metricType: MetricTypeSchema,
  thresholdBps: z.number().int().positive(),
  rebateBpsPerUnit: z.number().int().min(1).max(10_000),
  collateralStroops: z.string().regex(/^\d+$/),
  startTime: z.number().int().positive().optional(),
  durationDays: z.number().int().min(1).max(365).default(30),
});

const TxTopUpSchema = z.object({
  provider: StellarAddressSchema,
  slaId: z.number().int().positive(),
  amountStroops: z.string().regex(/^\d+$/),
});

const TxSlaActionSchema = z.object({
  provider: StellarAddressSchema,
  slaId: z.number().int().positive(),
});

const TxRegisterOracleSchema = z.object({
  owner: StellarAddressSchema,
  name: z.string().min(2).max(80),
  category: z.string().min(2).max(40),
  pubkey: z.string().regex(/^[0-9a-fA-F]{64}$/),
});

const TxRotateOracleKeySchema = z.object({
  owner: StellarAddressSchema,
  oracleId: z.number().int().positive(),
  newPubkey: z.string().regex(/^[0-9a-fA-F]{64}$/),
});

const TxSetOracleStatusSchema = z.object({
  caller: StellarAddressSchema,
  oracleId: z.number().int().positive(),
  active: z.boolean(),
});

const TxSubmitBreachSchema = z.object({
  submitter: StellarAddressSchema,
  slaId: z.number().int().positive(),
  breachUnits: z.number().int().positive(),
  observedValue: z.string().regex(/^-?\d+$/),
  nonce: z.number().int().positive(),
  attestedAt: z.number().int().positive(),
  signature: z.string().regex(/^[0-9a-fA-F]{128}$/),
});

const TxSubmitSignedSchema = z.object({
  signedXdr: z.string().min(10),
});

function requireApiKey(config: AppConfig, request: FastifyRequest, reply: FastifyReply): boolean {
  if (!config.apiKey) return true;
  const provided = request.headers["x-api-key"];
  if (provided !== config.apiKey) {
    void reply.code(401).send({ error: "Unauthorized: invalid or missing x-api-key" });
    return false;
  }
  return true;
}

function requireSandboxMode(config: AppConfig, reply: FastifyReply): boolean {
  if (config.slaVaultContractId && !config.enableDemoEndpoints) {
    void reply.code(403).send({
      error: "Sandbox mutation endpoints are disabled in on-chain mode; use /api/tx/* endpoints",
    });
    return false;
  }
  return true;
}

export async function processAttestation(
  store: SlaStore,
  indexer: SorobanIndexer,
  config: AppConfig,
  sla: SlaRow,
  att: SignedBreachAttestation,
): Promise<{ status: number; body: unknown }> {
  if (sla.status !== "Active") {
    return { status: 400, body: { error: "SLA is already settled or cancelled" } };
  }
  const nonce = Number(att.nonce);
  if (nonce <= sla.last_nonce) {
    return {
      status: 409,
      body: {
        error: "stale_nonce",
        message: `Nonce ${nonce} must be > last_nonce ${sla.last_nonce}`,
      },
    };
  }
  const now = Math.floor(Date.now() / 1000);
  const attestedAt = Number(att.attestedAt);
  if (attestedAt > now + 30) {
    return { status: 400, body: { error: "future_attestation" } };
  }
  if (attestedAt < sla.start_time || attestedAt > sla.end_time + 86_400) {
    return { status: 400, body: { error: "outside_sla_window" } };
  }
  if (!isThresholdBreached(sla.metric_type, sla.threshold_bps, BigInt(att.observedValue))) {
    return { status: 400, body: { error: "threshold_not_breached" } };
  }

  const oracle = store.getOracle(sla.oracle_id);
  if (oracle && !oracle.active) {
    return { status: 400, body: { error: "oracle_inactive" } };
  }

  const valid = await verifyBreachAttestation(att, sla.oracle_pubkey);
  if (!valid) {
    return { status: 401, body: { error: "Invalid Ed25519 oracle signature" } };
  }

  const { rebate, fee, payout } = calculateProRataRebate({
    collateralStroops: BigInt(sla.collateral),
    rebatedStroops: BigInt(sla.rebated),
    breachUnits: att.breachUnits,
    rebateBpsPerUnit: sla.rebate_bps_per_unit,
    feeBps: config.feeBps,
  });

  if (rebate <= 0n) {
    return { status: 400, body: { error: "collateral_exhausted" } };
  }

  let txHash = crypto.randomBytes(32).toString("hex");
  if (config.slaVaultContractId) {
    if (!config.relayerSecretKey) {
      return {
        status: 503,
        body: {
          error: "relayer_not_configured",
          message:
            "RELAYER_SECRET_KEY is required for server-side on-chain attestation submission; use /api/tx/submit-breach instead",
        },
      };
    }
    const relayer = Keypair.fromSecret(config.relayerSecretKey);
    const { xdr } = await buildSubmitBreachTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      vaultContractId: config.slaVaultContractId,
      submitter: relayer.publicKey(),
      attestation: att,
    });
    const tx = TransactionBuilder.fromXDR(xdr, config.networkPassphrase);
    tx.sign(relayer);
    const submitted = await submitSignedTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      signedXdr: tx.toXDR(),
    });
    if (submitted.status !== "SUCCESS") {
      return {
        status: 202,
        body: { status: submitted.status, txHash: submitted.hash },
      };
    }
    txHash = submitted.hash;
  }

  const nextRebated = (BigInt(sla.rebated) + rebate).toString();
  store.db
    .prepare("UPDATE slas SET rebated = ?, last_nonce = ? WHERE id = ?")
    .run(nextRebated, nonce, sla.id);

  const rRes = store.db
    .prepare(
      `INSERT INTO rebates (sla_id, client, breach_units, observed_value, nonce, payout, fee, signature, tx_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      sla.id,
      sla.client,
      att.breachUnits,
      att.observedValue,
      nonce,
      payout.toString(),
      fee.toString(),
      att.signature,
      txHash,
      now,
    );

  if (!config.slaVaultContractId) {
    indexer.recordLocalEvent("sla:rebate", {
      slaId: sla.id,
      client: sla.client,
      breachUnits: att.breachUnits,
      observedValue: att.observedValue,
      nonce,
      payout: payout.toString(),
      fee: fee.toString(),
      txHash,
    });
  }

  const rebateRow = store.db
    .prepare("SELECT * FROM rebates WHERE id = ?")
    .get(Number(rRes.lastInsertRowid));
  return { status: 200, body: { rebate: rebateRow, sla: store.getSla(sla.id) } };
}

export function registerSlaRoutes(
  app: FastifyInstance,
  store: SlaStore,
  indexer: SorobanIndexer,
  config: AppConfig,
  telemetryWorker?: TelemetryOracleWorker,
): void {
  app.get("/api/health", async () => ({
    status: "ok",
    protocol: "slaguard/v1",
    domainId: config.domainId,
    networkPassphrase: config.networkPassphrase,
    oracleRegistryContractId: config.oracleRegistryContractId,
    slaVaultContractId: config.slaVaultContractId,
    tokenContractId: config.tokenContractId,
    tokenSymbol: config.tokenSymbol,
    enableDemoEndpoints: config.enableDemoEndpoints,
    indexer: indexer.getStatus(),
  }));

  app.get("/api/stats", async () => {
    const slas = store.listSlas();
    const rebates = store.listRebates(1000);
    let totalCollateral = 0n;
    let totalRebated = 0n;
    let activeSlas = 0;

    for (const s of slas) {
      totalCollateral += BigInt(s.collateral);
      totalRebated += BigInt(s.rebated);
      if (s.status === "Active") activeSlas++;
    }

    return {
      activeSlas,
      totalSlas: slas.length,
      rebateCount: rebates.length,
      totalCollateralStroops: totalCollateral.toString(),
      totalRebatedStroops: totalRebated.toString(),
      remainingCollateralStroops: (totalCollateral - totalRebated).toString(),
      domainId: config.domainId,
      networkPassphrase: config.networkPassphrase,
      oracleRegistryContractId: config.oracleRegistryContractId,
      slaVaultContractId: config.slaVaultContractId,
      tokenSymbol: config.tokenSymbol,
      enableDemoEndpoints: config.enableDemoEndpoints,
      indexer: indexer.getStatus(),
    };
  });

  app.get("/api/oracles", async () => ({
    oracles: store.listOracles().map((o) => ({
      id: o.id,
      name: o.name,
      category: o.category,
      pubkey: o.pubkey,
      active: o.active,
      created_at: o.created_at,
    })),
  }));

  app.post("/api/oracles", async (request, reply) => {
    if (!requireSandboxMode(config, reply)) return;
    if (!requireApiKey(config, request, reply)) return;
    const parsed = CreateOracleSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const now = Math.floor(Date.now() / 1000);
    const res = store.db
      .prepare(
        "INSERT INTO oracles (name, category, pubkey, privkey_demo, active, created_at) VALUES (?, ?, ?, '', 1, ?)",
      )
      .run(
        parsed.data.name,
        parsed.data.category,
        parsed.data.pubkey.toLowerCase(),
        now,
      );
    const oracle = store.getOracle(Number(res.lastInsertRowid))!;
    return reply.code(201).send({ oracle });
  });

  app.post("/api/oracles/:id/rotate-key", async (request, reply) => {
    if (!requireSandboxMode(config, reply)) return;
    if (!requireApiKey(config, request, reply)) return;
    const id = Number((request.params as { id: string }).id);
    const oracle = store.getOracle(id);
    if (!oracle) return reply.code(404).send({ error: "Oracle not found" });
    const parsed = RotateOracleKeySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    store.projectOracleKeyRotated({ id, pubkey: parsed.data.newPubkey });
    indexer.recordLocalEvent("ora:key", { oracleId: id, newPubkey: parsed.data.newPubkey.toLowerCase() });
    return { oracle: store.getOracle(id) };
  });

  app.post("/api/oracles/:id/status", async (request, reply) => {
    if (!requireSandboxMode(config, reply)) return;
    if (!requireApiKey(config, request, reply)) return;
    const id = Number((request.params as { id: string }).id);
    const oracle = store.getOracle(id);
    if (!oracle) return reply.code(404).send({ error: "Oracle not found" });
    const parsed = SetOracleStatusSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    store.projectOracleStatus({ id, active: parsed.data.active });
    indexer.recordLocalEvent("ora:status", { oracleId: id, active: parsed.data.active });
    return { oracle: store.getOracle(id) };
  });

  app.get("/api/slas", async () => ({ slas: store.listSlas() }));

  app.post("/api/slas", async (request, reply) => {
    if (!requireSandboxMode(config, reply)) return;
    if (!requireApiKey(config, request, reply)) return;
    const parsed = CreateSlaSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    const oracle = store.getOracle(d.oracleId);
    if (!oracle) return reply.code(404).send({ error: "Oracle not found" });
    if (!oracle.active) return reply.code(400).send({ error: "Oracle is inactive" });

    const now = Math.floor(Date.now() / 1000);
    const startTime = d.startTime ?? now;
    const end = startTime + d.durationDays * 86_400;
    const res = store.db
      .prepare(
        `INSERT INTO slas
         (title, provider, client, oracle_id, oracle_pubkey, metric_type, threshold_label, threshold_bps, rebate_bps_per_unit, collateral, rebated, last_nonce, start_time, end_time, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '0', 0, ?, ?, 'Active', ?)`,
      )
      .run(
        d.title,
        d.provider,
        d.client,
        oracle.id,
        oracle.pubkey,
        d.metricType,
        d.thresholdLabel,
        d.thresholdBps,
        d.rebateBpsPerUnit,
        d.collateralStroops,
        startTime,
        end,
        now,
      );
    const sla = store.getSla(Number(res.lastInsertRowid))!;
    indexer.recordLocalEvent("sla:new", {
      slaId: sla.id,
      provider: sla.provider,
      client: sla.client,
      collateral: sla.collateral,
    });
    return reply.code(201).send({ sla });
  });

  app.post("/api/slas/:id/topup", async (request, reply) => {
    if (!requireSandboxMode(config, reply)) return;
    if (!requireApiKey(config, request, reply)) return;
    const id = Number((request.params as { id: string }).id);
    const parsed = TopUpSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const sla = store.getSla(id);
    if (!sla) return reply.code(404).send({ error: "SLA not found" });
    if (sla.status !== "Active") return reply.code(400).send({ error: "SLA not active" });

    const next = (BigInt(sla.collateral) + BigInt(parsed.data.amountStroops)).toString();
    store.db.prepare("UPDATE slas SET collateral = ? WHERE id = ?").run(next, id);
    indexer.recordLocalEvent("sla:topup", { slaId: id, newCollateral: next });
    return { sla: store.getSla(id) };
  });

  app.post("/api/slas/:id/attest", async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const sla = store.getSla(id);
    if (!sla) return reply.code(404).send({ error: "SLA not found" });

    const parsed = AttestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const res = await processAttestation(store, indexer, config, sla, {
      domainId: config.domainId,
      slaId: String(id),
      breachUnits: parsed.data.breachUnits,
      observedValue: parsed.data.observedValue,
      nonce: String(parsed.data.nonce),
      attestedAt: String(parsed.data.attestedAt),
      signature: parsed.data.signature,
    });
    return reply.code(res.status).send(res.body);
  });

  app.post("/api/slas/:id/simulate-breach", async (request, reply) => {
    if (!config.enableDemoEndpoints) {
      return reply.code(403).send({ error: "Demo endpoints are disabled" });
    }
    if (!requireApiKey(config, request, reply)) return;
    const id = Number((request.params as { id: string }).id);
    const sla = store.getSla(id);
    if (!sla) return reply.code(404).send({ error: "SLA not found" });

    const oracle = store.getOracle(sla.oracle_id);
    if (!oracle?.privkey_demo) {
      return reply.code(400).send({ error: "No demo oracle key configured for this SLA" });
    }

    const parsed = SimulateBreachSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const nextNonce = sla.last_nonce + 1;
    const now = Math.floor(Date.now() / 1000);
    const signed = await signBreachAttestation(
      {
        domainId: config.domainId,
        slaId: sla.id,
        breachUnits: parsed.data.breachUnits,
        observedValue: BigInt(parsed.data.observedValue),
        nonce: nextNonce,
        attestedAt: now,
      },
      oracle.privkey_demo,
    );

    const res = await processAttestation(store, indexer, config, sla, signed);
    return reply.code(res.status).send({ ...(res.body as object), attestation: signed });
  });

  app.post("/api/slas/:id/release", async (request, reply) => {
    if (!requireSandboxMode(config, reply)) return;
    if (!requireApiKey(config, request, reply)) return;
    const id = Number((request.params as { id: string }).id);
    const sla = store.getSla(id);
    if (!sla) return reply.code(404).send({ error: "SLA not found" });
    if (sla.status !== "Active") return reply.code(400).send({ error: "SLA already settled" });

    const body = request.body as { forceEnd?: boolean } | undefined;
    if (body?.forceEnd && !config.enableDemoEndpoints) {
      return reply.code(403).send({ error: "forceEnd is disabled in live mode" });
    }
    const now = Math.floor(Date.now() / 1000);
    if (!body?.forceEnd && now < sla.end_time + 86_400) {
      return reply.code(400).send({ error: "reporting_window_open" });
    }

    const released = (BigInt(sla.collateral) - BigInt(sla.rebated)).toString();
    store.db.prepare("UPDATE slas SET status = 'Settled' WHERE id = ?").run(id);
    indexer.recordLocalEvent("sla:release", { slaId: id, releasedAmount: released });
    return { sla: store.getSla(id), releasedAmountStroops: released };
  });

  app.post("/api/slas/:id/cancel", async (request, reply) => {
    if (!requireSandboxMode(config, reply)) return;
    if (!requireApiKey(config, request, reply)) return;
    const id = Number((request.params as { id: string }).id);
    const sla = store.getSla(id);
    if (!sla) return reply.code(404).send({ error: "SLA not found" });
    if (sla.status !== "Active") return reply.code(400).send({ error: "SLA not active" });
    const now = Math.floor(Date.now() / 1000);
    if (now >= sla.start_time || BigInt(sla.rebated) > 0n) {
      return reply.code(400).send({ error: "sla_already_started" });
    }

    store.db.prepare("UPDATE slas SET status = 'Cancelled' WHERE id = ?").run(id);
    indexer.recordLocalEvent("sla:cancel", { slaId: id, refundedAmount: sla.collateral });
    return { sla: store.getSla(id), refundedAmountStroops: sla.collateral };
  });

  app.post("/api/telemetry/ingest", async (request, reply) => {
    if (!requireApiKey(config, request, reply)) return;
    const parsed = TelemetryIngestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const worker =
      telemetryWorker ??
      new TelemetryOracleWorker(store, config, (sla, att) =>
        processAttestation(store, indexer, config, sla, att),
      );
    const out = await worker.evaluateAndAttest(
      parsed.data.slaId,
      BigInt(parsed.data.observedValue),
      parsed.data.breachUnits,
    );
    if (out.result && out.result.status >= 400) {
      return reply.code(out.result.status).send(out.result.body);
    }
    return {
      breached: out.breached,
      attestation: out.attestation,
      ...(out.result?.body as object | undefined),
    };
  });

  app.get("/api/telemetry/probes", async () => ({
    probes: telemetryWorker ? telemetryWorker.listProbes() : store.listProbes(),
  }));

  app.post("/api/telemetry/probes", async (request, reply) => {
    if (!requireApiKey(config, request, reply)) return;
    const parsed = TelemetryProbeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const sla = store.getSla(parsed.data.slaId);
    if (!sla) return reply.code(404).send({ error: "SLA not found" });

    const probe = telemetryWorker
      ? telemetryWorker.registerProbe(parsed.data.slaId, parsed.data.url)
      : store.upsertProbe(parsed.data.slaId, parsed.data.url);
    return reply.code(201).send({ probe });
  });

  app.delete("/api/telemetry/probes/:slaId", async (request, reply) => {
    if (!requireApiKey(config, request, reply)) return;
    const slaId = Number((request.params as { slaId: string }).slaId);
    const removed = telemetryWorker
      ? telemetryWorker.removeProbe(slaId)
      : store.deleteProbe(slaId);
    if (!removed) return reply.code(404).send({ error: "Probe not found" });
    return { deleted: true, slaId };
  });

  // Soroban unsigned XDR transaction builders + signed XDR submitter
  app.post("/api/tx/create-sla", async (request, reply) => {
    if (!config.slaVaultContractId) {
      return reply.code(400).send({ error: "SLA_VAULT_CONTRACT_ID is not configured" });
    }
    const parsed = TxCreateSlaSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    const oracleIds = d.oracleIds ?? (d.oracleId ? [d.oracleId] : [1]);
    const startTime = d.startTime ?? Math.floor(Date.now() / 1000);
    const endTime = startTime + d.durationDays * 86_400;
    const res = await buildCreateSlaTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      vaultContractId: config.slaVaultContractId,
      provider: d.provider,
      client: d.client,
      oracleIds,
      quorum: d.quorum,
      metricTypeIndex: METRIC_TYPE_INDEX[d.metricType],
      thresholdBps: d.thresholdBps,
      rebateBpsPerUnit: d.rebateBpsPerUnit,
      collateral: d.collateralStroops,
      disputeWindowSecs: d.disputeWindowSecs,
      startTime,
      endTime,
    });
    return res;
  });

  app.post("/api/tx/topup", async (request, reply) => {
    if (!config.slaVaultContractId) {
      return reply.code(400).send({ error: "SLA_VAULT_CONTRACT_ID is not configured" });
    }
    const parsed = TxTopUpSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return buildTopUpCollateralTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      vaultContractId: config.slaVaultContractId,
      provider: parsed.data.provider,
      slaId: parsed.data.slaId,
      amount: parsed.data.amountStroops,
    });
  });

  app.post("/api/tx/release", async (request, reply) => {
    if (!config.slaVaultContractId) {
      return reply.code(400).send({ error: "SLA_VAULT_CONTRACT_ID is not configured" });
    }
    const parsed = TxSlaActionSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return buildReleaseCollateralTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      vaultContractId: config.slaVaultContractId,
      provider: parsed.data.provider,
      slaId: parsed.data.slaId,
    });
  });

  app.post("/api/tx/cancel", async (request, reply) => {
    if (!config.slaVaultContractId) {
      return reply.code(400).send({ error: "SLA_VAULT_CONTRACT_ID is not configured" });
    }
    const parsed = TxSlaActionSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return buildCancelSlaTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      vaultContractId: config.slaVaultContractId,
      provider: parsed.data.provider,
      slaId: parsed.data.slaId,
    });
  });

  app.post("/api/tx/register-oracle", async (request, reply) => {
    if (!config.oracleRegistryContractId) {
      return reply.code(400).send({ error: "ORACLE_REGISTRY_CONTRACT_ID is not configured" });
    }
    const parsed = TxRegisterOracleSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return buildRegisterOracleTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      registryContractId: config.oracleRegistryContractId,
      owner: parsed.data.owner,
      name: parsed.data.name,
      category: parsed.data.category,
      pubkeyHex: parsed.data.pubkey,
    });
  });

  app.post("/api/tx/rotate-oracle-key", async (request, reply) => {
    if (!config.oracleRegistryContractId) {
      return reply.code(400).send({ error: "ORACLE_REGISTRY_CONTRACT_ID is not configured" });
    }
    const parsed = TxRotateOracleKeySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return buildRotateOracleKeyTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      registryContractId: config.oracleRegistryContractId,
      owner: parsed.data.owner,
      oracleId: parsed.data.oracleId,
      newPubkeyHex: parsed.data.newPubkey,
    });
  });

  app.post("/api/tx/set-oracle-status", async (request, reply) => {
    if (!config.oracleRegistryContractId) {
      return reply.code(400).send({ error: "ORACLE_REGISTRY_CONTRACT_ID is not configured" });
    }
    const parsed = TxSetOracleStatusSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return buildSetOracleStatusTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      registryContractId: config.oracleRegistryContractId,
      caller: parsed.data.caller,
      oracleId: parsed.data.oracleId,
      active: parsed.data.active,
    });
  });

  app.post("/api/tx/submit-breach", async (request, reply) => {
    if (!config.slaVaultContractId) {
      return reply.code(400).send({ error: "SLA_VAULT_CONTRACT_ID is not configured" });
    }
    const parsed = TxSubmitBreachSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const sla = store.getSla(parsed.data.slaId);
    return buildSubmitBreachTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      vaultContractId: config.slaVaultContractId,
      submitter: parsed.data.submitter,
      fallbackOracleId: sla?.oracle_id ?? 1,
      attestation: {
        domainId: config.domainId,
        slaId: String(parsed.data.slaId),
        breachUnits: parsed.data.breachUnits,
        observedValue: parsed.data.observedValue,
        nonce: String(parsed.data.nonce),
        attestedAt: String(parsed.data.attestedAt),
        signature: parsed.data.signature,
      },
    });
  });

  app.post("/api/tx/finalize-rebate", async (request, reply) => {
    if (!config.slaVaultContractId) {
      return reply.code(400).send({ error: "SLA_VAULT_CONTRACT_ID is not configured" });
    }
    const body = z
      .object({ submitter: StellarAddressSchema, rebateId: z.number().int().positive() })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    return buildFinalizeRebateTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      vaultContractId: config.slaVaultContractId,
      submitter: body.data.submitter,
      rebateId: body.data.rebateId,
    });
  });

  app.post("/api/tx/challenge-rebate", async (request, reply) => {
    if (!config.slaVaultContractId) {
      return reply.code(400).send({ error: "SLA_VAULT_CONTRACT_ID is not configured" });
    }
    const body = z
      .object({
        provider: StellarAddressSchema,
        rebateId: z.number().int().positive(),
        reasonHashHex: z.string().regex(/^[0-9a-fA-F]{64}$/),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    return buildChallengeRebateTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      vaultContractId: config.slaVaultContractId,
      provider: body.data.provider,
      rebateId: body.data.rebateId,
      reasonHashHex: body.data.reasonHashHex,
    });
  });

  app.post("/api/tx/stake-oracle", async (request, reply) => {
    if (!config.oracleRegistryContractId) {
      return reply.code(400).send({ error: "ORACLE_REGISTRY_CONTRACT_ID is not configured" });
    }
    const body = z
      .object({
        owner: StellarAddressSchema,
        oracleId: z.number().int().positive(),
        amountStroops: z.string().regex(/^\d+$/),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    return buildStakeOracleTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      registryContractId: config.oracleRegistryContractId,
      owner: body.data.owner,
      oracleId: body.data.oracleId,
      amount: body.data.amountStroops,
    });
  });

  // Production telemetry & ERP adapters
  app.post("/api/adapters/prometheus/probe", async (request, reply) => {
    if (!requireApiKey(config, request, reply)) return;
    const body = z
      .object({
        slaId: z.number().int().positive(),
        baseUrl: z.string().url(),
        query: z.string().min(1),
        scaleFactor: z.number().positive().default(100),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const reading = await queryPrometheusMetric(body.data);
    if (!telemetryWorker) {
      return { reading: { ...reading, observedValue: reading.observedValue.toString() } };
    }
    const res = await telemetryWorker.evaluateAndAttest(
      body.data.slaId,
      reading.observedValue,
      reading.breachUnits,
    );
    return { reading: { ...reading, observedValue: reading.observedValue.toString() }, ...res };
  });

  app.post("/api/adapters/datadog/probe", async (request, reply) => {
    if (!requireApiKey(config, request, reply)) return;
    const body = z
      .object({
        slaId: z.number().int().positive(),
        query: z.string().min(1),
        apiKey: z.string().min(1),
        appKey: z.string().min(1),
        site: z.string().optional(),
        scaleFactor: z.number().positive().default(100),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const reading = await queryDatadogMetric(body.data);
    if (!telemetryWorker) {
      return { reading: { ...reading, observedValue: reading.observedValue.toString() } };
    }
    const res = await telemetryWorker.evaluateAndAttest(
      body.data.slaId,
      reading.observedValue,
      reading.breachUnits,
    );
    return { reading: { ...reading, observedValue: reading.observedValue.toString() }, ...res };
  });

  app.post("/api/adapters/webhook/:slaId", async (request, reply) => {
    const slaId = Number((request.params as { slaId: string }).slaId);
    const secret = process.env.WEBHOOK_HMAC_SECRET || config.apiKey || "slaguard-webhook-secret";
    const sigHeader = request.headers["x-slaguard-signature"] as string | undefined;
    const raw = JSON.stringify(request.body ?? {});
    if (!verifyHmacSignature(raw, secret, sigHeader)) {
      return reply.code(401).send({ error: "Invalid HMAC signature" });
    }
    const body = z
      .object({
        observedValue: z.string().regex(/^-?\d+$/),
        breachUnits: z.number().int().min(1).max(20).default(1),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    if (!telemetryWorker) {
      return reply.code(503).send({ error: "Telemetry worker not initialized" });
    }
    return telemetryWorker.evaluateAndAttest(
      slaId,
      BigInt(body.data.observedValue),
      body.data.breachUnits,
    );
  });

  app.post("/api/adapters/erp/dispatch", async (request, reply) => {
    if (!requireApiKey(config, request, reply)) return;
    const body = z
      .object({
        webhookUrl: z.string().url(),
        secret: z.string().min(8),
        slaId: z.number().int().positive(),
        rebateId: z.number().int().positive(),
        client: StellarAddressSchema,
        amountStroops: z.string().regex(/^\d+$/),
        txHash: z.string().min(1),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const amountUsdc = (Number(body.data.amountStroops) / 10_000_000).toFixed(2);
    return dispatchErpCreditNote(body.data.webhookUrl, body.data.secret, {
      creditNoteId: `SLAGRD-CN-${body.data.rebateId}`,
      slaId: body.data.slaId,
      client: body.data.client,
      amountStroops: body.data.amountStroops,
      amountUsdc,
      txHash: body.data.txHash,
      timestamp: Math.floor(Date.now() / 1000),
    });
  });

  app.post("/api/tx/submit", async (request, reply) => {
    const parsed = TxSubmitSignedSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const result = await submitSignedTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      signedXdr: parsed.data.signedXdr,
    });
    await indexer.pollOnce();
    return result;
  });

  app.get("/api/rebates", async () => ({ rebates: store.listRebates(50) }));
  app.get("/api/events", async () => ({ events: store.listEvents(50) }));
}
