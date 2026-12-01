import crypto from "node:crypto";
import {
  calculateProRataRebate,
  signBreachAttestation,
  verifyBreachAttestation,
  type SignedBreachAttestation,
} from "@slaguard/sdk";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { SlaRow, SlaStore } from "../db.js";
import type { SorobanIndexer } from "../indexer.js";

const CreateOracleSchema = z.object({
  name: z.string().min(2).max(80),
  category: z.string().min(2).max(40),
  pubkey: z.string().regex(/^[0-9a-fA-F]{64}$/),
});

const CreateSlaSchema = z.object({
  title: z.string().min(3).max(120),
  provider: z.string().min(4),
  client: z.string().min(4),
  oracleId: z.number().int().positive(),
  metricType: z.enum(["CloudUptime", "FreightDelivery", "ColdChainTemp"]),
  thresholdLabel: z.string().min(2).max(80),
  thresholdBps: z.number().int().positive().default(9990),
  rebateBpsPerUnit: z.number().int().min(1).max(10_000),
  collateralStroops: z.string().regex(/^\d+$/),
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

async function processAttestation(
  store: SlaStore,
  indexer: SorobanIndexer,
  config: AppConfig,
  sla: SlaRow,
  att: SignedBreachAttestation,
): Promise<{ status: number; body: unknown }> {
  if (sla.status !== "Active") {
    return { status: 400, body: { error: "SLA is already settled" } };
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
  const attestedAt = Number(att.attestedAt);
  if (attestedAt < sla.start_time || attestedAt > sla.end_time + 86_400) {
    return { status: 400, body: { error: "outside_sla_window" } };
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

  const nextRebated = (BigInt(sla.rebated) + rebate).toString();
  const txHash = crypto.randomBytes(32).toString("hex");
  const now = Math.floor(Date.now() / 1000);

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
): void {
  app.get("/api/health", async () => ({
    status: "ok",
    protocol: "slaguard/v1",
    domainId: config.domainId,
    networkPassphrase: config.networkPassphrase,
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

  app.get("/api/slas", async () => ({ slas: store.listSlas() }));

  app.post("/api/slas", async (request, reply) => {
    const parsed = CreateSlaSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    const oracle = store.getOracle(d.oracleId);
    if (!oracle) return reply.code(404).send({ error: "Oracle not found" });

    const now = Math.floor(Date.now() / 1000);
    const end = now + d.durationDays * 86_400;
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
        now,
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
    const id = Number((request.params as { id: string }).id);
    const sla = store.getSla(id);
    if (!sla) return reply.code(404).send({ error: "SLA not found" });
    if (sla.status !== "Active") return reply.code(400).send({ error: "SLA already settled" });

    const body = request.body as { forceEnd?: boolean } | undefined;
    const now = Math.floor(Date.now() / 1000);
    if (!body?.forceEnd && now < sla.end_time + 86_400) {
      return reply.code(400).send({ error: "reporting_window_open" });
    }

    const released = (BigInt(sla.collateral) - BigInt(sla.rebated)).toString();
    store.db.prepare("UPDATE slas SET status = 'Settled' WHERE id = ?").run(id);
    indexer.recordLocalEvent("sla:release", { slaId: id, releasedAmount: released });
    return { sla: store.getSla(id), releasedAmountStroops: released };
  });

  app.get("/api/rebates", async () => ({ rebates: store.listRebates(50) }));
  app.get("/api/events", async () => ({ events: store.listEvents(50) }));
}
