import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Keypair } from "@stellar/stellar-sdk";

function demoStellarAddress(seedByte: number): string {
  return Keypair.fromRawEd25519Seed(Buffer.alloc(32, seedByte)).publicKey();
}

function deriveEd25519PubkeyHex(privHex: string): string {
  // Wrap raw 32-byte Ed25519 seed in PKCS#8 DER header (302e020100300506032b657004220420)
  const pkcs8 = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.from(privHex, "hex"),
  ]);
  const keyObj = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const spki = crypto.createPublicKey(keyObj).export({ format: "der", type: "spki" });
  return spki.subarray(-32).toString("hex");
}

export interface OracleRow {
  id: number;
  name: string;
  category: string;
  pubkey: string;
  privkey_demo: string;
  active: number;
  created_at: number;
}

export interface SlaRow {
  id: number;
  title: string;
  provider: string;
  client: string;
  oracle_id: number;
  oracle_pubkey: string;
  metric_type: "CloudUptime" | "FreightDelivery" | "ColdChainTemp" | "CustomBelow" | "CustomAbove";
  threshold_label: string;
  threshold_bps: number;
  rebate_bps_per_unit: number;
  collateral: string;
  rebated: string;
  last_nonce: number;
  start_time: number;
  end_time: number;
  status: "Active" | "Settled" | "Cancelled";
  created_at: number;
}

export interface RebateRow {
  id: number;
  sla_id: number;
  client: string;
  breach_units: number;
  observed_value: string;
  nonce: number;
  payout: string;
  fee: string;
  signature: string;
  tx_hash: string;
  created_at: number;
}

export interface ChainEventRow {
  id: number;
  event_id: string | null;
  tx_hash: string;
  ledger: number;
  contract_id: string;
  event_type: string;
  payload_json: string;
  created_at: number;
}

export interface TelemetryProbeRow {
  sla_id: number;
  url: string;
  created_at: number;
}

export function formatThresholdLabel(
  metricType: SlaRow["metric_type"],
  thresholdBps: number,
): string {
  if (metricType === "ColdChainTemp") {
    return `<= ${(thresholdBps / 100).toFixed(1)}°C continuous`;
  }
  if (metricType === "FreightDelivery") {
    return `<= ${(thresholdBps / 100).toFixed(1)}h delivery`;
  }
  if (metricType === "CustomBelow") {
    return `>= ${thresholdBps} (min threshold)`;
  }
  if (metricType === "CustomAbove") {
    return `<= ${thresholdBps} (max threshold)`;
  }
  return `>= ${(thresholdBps / 100).toFixed(2)}% uptime`;
}

export class SlaStore {
  public readonly db: DatabaseSync;

  constructor(dbPath: string, options: { seedDemo?: boolean } = {}) {
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.migrate();
    if (options.seedDemo) {
      this.seedDemoData();
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS oracles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        pubkey TEXT NOT NULL,
        privkey_demo TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS slas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        provider TEXT NOT NULL,
        client TEXT NOT NULL,
        oracle_id INTEGER NOT NULL,
        oracle_pubkey TEXT NOT NULL,
        metric_type TEXT NOT NULL,
        threshold_label TEXT NOT NULL,
        threshold_bps INTEGER NOT NULL,
        rebate_bps_per_unit INTEGER NOT NULL,
        collateral TEXT NOT NULL,
        rebated TEXT NOT NULL DEFAULT '0',
        last_nonce INTEGER NOT NULL DEFAULT 0,
        start_time INTEGER NOT NULL,
        end_time INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'Active',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rebates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sla_id INTEGER NOT NULL,
        client TEXT NOT NULL,
        breach_units INTEGER NOT NULL,
        observed_value TEXT NOT NULL,
        nonce INTEGER NOT NULL,
        payout TEXT NOT NULL,
        fee TEXT NOT NULL,
        signature TEXT NOT NULL,
        tx_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chain_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT UNIQUE,
        tx_hash TEXT NOT NULL DEFAULT '',
        ledger INTEGER NOT NULL,
        contract_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS indexer_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS telemetry_probes (
        sla_id INTEGER PRIMARY KEY,
        url TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);

    const cols = this.db
      .prepare("PRAGMA table_info(chain_events)")
      .all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has("event_id")) {
      this.db.exec("ALTER TABLE chain_events ADD COLUMN event_id TEXT;");
      this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_chain_events_event_id ON chain_events(event_id);");
    }
    if (!colNames.has("tx_hash")) {
      this.db.exec("ALTER TABLE chain_events ADD COLUMN tx_hash TEXT NOT NULL DEFAULT '';");
    }
  }

  private seedDemoData(): void {
    const row = this.db
      .prepare("SELECT COUNT(*) as cnt FROM oracles")
      .get() as { cnt: number };
    if (row.cnt > 0) return;

    const now = Math.floor(Date.now() / 1000);
    // Deterministic 32-byte demo oracle private keys so sync constructor works cleanly
    const keys = [
      "1111111111111111111111111111111111111111111111111111111111111111",
      "2222222222222222222222222222222222222222222222222222222222222222",
      "3333333333333333333333333333333333333333333333333333333333333333",
    ];
    const pubkeys = keys.map(deriveEd25519PubkeyHex);

    const insertOracle = this.db.prepare(`
      INSERT INTO oracles (name, category, pubkey, privkey_demo, active, created_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `);

    insertOracle.run("ChainPulse Uptime Oracle", "CloudUptime", pubkeys[0], keys[0], now);
    insertOracle.run("CryoChain IoT Gateway", "ColdChainTemp", pubkeys[1], keys[1], now);
    insertOracle.run("PortLink Freight Beacon", "FreightDelivery", pubkeys[2], keys[2], now);

    const insertSla = this.db.prepare(`
      INSERT INTO slas
      (title, provider, client, oracle_id, oracle_pubkey, metric_type, threshold_label, threshold_bps, rebate_bps_per_unit, collateral, rebated, last_nonce, start_time, end_time, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '0', 0, ?, ?, 'Active', ?)
    `);

    const end = now + 30 * 86_400;
    insertSla.run(
      "Nebula Cloud 99.95% API Uptime",
      demoStellarAddress(0x11),
      demoStellarAddress(0x21),
      1,
      pubkeys[0],
      "CloudUptime",
      ">= 99.95% uptime",
      9995,
      500, // 5% per breach unit
      "50000000000", // $5,000 USDC
      now - 3600,
      end,
      now,
    );
    insertSla.run(
      "BioLogix Cold-Chain Pharma (2°C–8°C)",
      demoStellarAddress(0x12),
      demoStellarAddress(0x22),
      2,
      pubkeys[1],
      "ColdChainTemp",
      "<= 8.0°C continuous",
      800,
      1000, // 10% per breach unit
      "100000000000", // $10,000 USDC
      now - 3600,
      end,
      now,
    );
    insertSla.run(
      "TransGlobal Express Port Delivery Window",
      demoStellarAddress(0x13),
      demoStellarAddress(0x23),
      3,
      pubkeys[2],
      "FreightDelivery",
      "<= 24h port clearance",
      2400,
      400, // 4% per breach unit
      "30000000000", // $3,000 USDC
      now - 3600,
      end,
      now,
    );
  }

  listOracles(): OracleRow[] {
    return this.db
      .prepare("SELECT * FROM oracles ORDER BY id ASC")
      .all() as unknown as OracleRow[];
  }

  getOracle(id: number): OracleRow | undefined {
    return this.db
      .prepare("SELECT * FROM oracles WHERE id = ?")
      .get(id) as unknown as OracleRow | undefined;
  }

  listSlas(): SlaRow[] {
    return this.db
      .prepare("SELECT * FROM slas ORDER BY id DESC")
      .all() as unknown as SlaRow[];
  }

  getSla(id: number): SlaRow | undefined {
    return this.db
      .prepare("SELECT * FROM slas WHERE id = ?")
      .get(id) as unknown as SlaRow | undefined;
  }

  listRebates(limit = 50): RebateRow[] {
    return this.db
      .prepare("SELECT * FROM rebates ORDER BY id DESC LIMIT ?")
      .all(limit) as unknown as RebateRow[];
  }

  listEvents(limit = 50): ChainEventRow[] {
    return this.db
      .prepare("SELECT * FROM chain_events ORDER BY id DESC LIMIT ?")
      .all(limit) as unknown as ChainEventRow[];
  }

  insertChainEvent(input: {
    eventId?: string;
    txHash?: string;
    ledger: number;
    contractId: string;
    eventType: string;
    payload: unknown;
  }): { inserted: boolean; row?: ChainEventRow } {
    const now = Math.floor(Date.now() / 1000);
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO chain_events (event_id, tx_hash, ledger, contract_id, event_type, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventId ?? null,
        input.txHash ?? "",
        input.ledger,
        input.contractId,
        input.eventType,
        JSON.stringify(input.payload),
        now,
      );
    if (Number(res.changes) === 0) {
      return { inserted: false };
    }
    const row = this.db
      .prepare("SELECT * FROM chain_events WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as unknown as ChainEventRow;
    return { inserted: true, row };
  }

  projectOracleRegistered(input: {
    id: number;
    name: string;
    category: string;
    pubkey: string;
    active?: boolean;
  }): void {
    const now = Math.floor(Date.now() / 1000);
    const activeVal = input.active === false ? 0 : 1;
    this.db
      .prepare(
        `INSERT INTO oracles (id, name, category, pubkey, privkey_demo, active, created_at)
         VALUES (?, ?, ?, ?, '', ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           category = excluded.category,
           pubkey = excluded.pubkey,
           active = excluded.active`,
      )
      .run(input.id, input.name, input.category, input.pubkey.toLowerCase(), activeVal, now);
  }

  projectOracleKeyRotated(input: { id: number; pubkey: string }): void {
    const pub = input.pubkey.toLowerCase();
    this.db.prepare("UPDATE oracles SET pubkey = ? WHERE id = ?").run(pub, input.id);
    this.db.prepare("UPDATE slas SET oracle_pubkey = ? WHERE oracle_id = ?").run(pub, input.id);
  }

  projectOracleStatus(input: { id: number; active: boolean }): void {
    this.db
      .prepare("UPDATE oracles SET active = ? WHERE id = ?")
      .run(input.active ? 1 : 0, input.id);
  }

  projectSlaCreated(input: {
    id: number;
    provider: string;
    client: string;
    oracleId: number;
    metricType?: SlaRow["metric_type"];
    thresholdBps?: number;
    thresholdLabel?: string;
    collateral: string;
    rebated?: string;
    lastNonce?: number;
    rebateBpsPerUnit: number;
    startTime: number;
    endTime: number;
    status?: SlaRow["status"];
  }): void {
    const now = Math.floor(Date.now() / 1000);
    const oracle = this.getOracle(input.oracleId);
    const oraclePubkey = oracle?.pubkey ?? "";
    const metricType =
      input.metricType ??
      (oracle?.category === "ColdChainTemp" || oracle?.category === "FreightDelivery"
        ? oracle.category
        : "CloudUptime");
    const thresholdBps = input.thresholdBps ?? 9990;
    const thresholdLabel =
      input.thresholdLabel ??
      (input.thresholdBps !== undefined
        ? formatThresholdLabel(metricType, thresholdBps)
        : "On-chain threshold");
    const rebated = input.rebated ?? "0";
    const lastNonce = input.lastNonce ?? 0;
    const status = input.status ?? "Active";

    this.db
      .prepare(
        `INSERT INTO slas
         (id, title, provider, client, oracle_id, oracle_pubkey, metric_type, threshold_label, threshold_bps, rebate_bps_per_unit, collateral, rebated, last_nonce, start_time, end_time, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           oracle_pubkey = excluded.oracle_pubkey,
           metric_type = excluded.metric_type,
           threshold_label = excluded.threshold_label,
           threshold_bps = excluded.threshold_bps,
           collateral = excluded.collateral,
           rebated = excluded.rebated,
           last_nonce = excluded.last_nonce,
           status = excluded.status`,
      )
      .run(
        input.id,
        `On-Chain SLA #${input.id}`,
        input.provider,
        input.client,
        input.oracleId,
        oraclePubkey,
        metricType,
        thresholdLabel,
        thresholdBps,
        input.rebateBpsPerUnit,
        input.collateral,
        rebated,
        lastNonce,
        input.startTime,
        input.endTime,
        status,
        now,
      );
  }

  projectCollateralToppedUp(input: { slaId: number; newCollateral: string }): void {
    this.db
      .prepare("UPDATE slas SET collateral = ? WHERE id = ?")
      .run(input.newCollateral, input.slaId);
  }

  projectRebateDisbursed(input: {
    slaId: number;
    client: string;
    breachUnits: number;
    observedValue: string;
    nonce: number;
    payout: string;
    fee: string;
    totalRebated: string;
    txHash: string;
  }): void {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare("UPDATE slas SET rebated = ?, last_nonce = MAX(last_nonce, ?) WHERE id = ?")
      .run(input.totalRebated, input.nonce, input.slaId);

    const existing = this.db
      .prepare("SELECT id FROM rebates WHERE sla_id = ? AND nonce = ?")
      .get(input.slaId, input.nonce) as { id: number } | undefined;
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO rebates (sla_id, client, breach_units, observed_value, nonce, payout, fee, signature, tx_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'onchain', ?, ?)`,
        )
        .run(
          input.slaId,
          input.client,
          input.breachUnits,
          input.observedValue,
          input.nonce,
          input.payout,
          input.fee,
          input.txHash,
          now,
        );
    }
  }

  projectCollateralReleased(input: { slaId: number; totalRebated: string }): void {
    this.db
      .prepare("UPDATE slas SET status = 'Settled', rebated = ? WHERE id = ?")
      .run(input.totalRebated, input.slaId);
  }

  projectSlaCancelled(input: { slaId: number }): void {
    this.db
      .prepare("UPDATE slas SET status = 'Cancelled' WHERE id = ?")
      .run(input.slaId);
  }

  getIndexerCursor(key: string): string | null {
    const row = this.db
      .prepare("SELECT value FROM indexer_state WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setIndexerCursor(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO indexer_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  listProbes(): TelemetryProbeRow[] {
    return this.db
      .prepare("SELECT * FROM telemetry_probes ORDER BY sla_id ASC")
      .all() as unknown as TelemetryProbeRow[];
  }

  upsertProbe(slaId: number, url: string): TelemetryProbeRow {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO telemetry_probes (sla_id, url, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(sla_id) DO UPDATE SET url = excluded.url`,
      )
      .run(slaId, url, now);
    return this.db
      .prepare("SELECT * FROM telemetry_probes WHERE sla_id = ?")
      .get(slaId) as unknown as TelemetryProbeRow;
  }

  deleteProbe(slaId: number): boolean {
    const res = this.db
      .prepare("DELETE FROM telemetry_probes WHERE sla_id = ?")
      .run(slaId);
    return Number(res.changes) > 0;
  }

  close(): void {
    this.db.close();
  }
}
