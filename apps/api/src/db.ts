import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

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
  metric_type: "CloudUptime" | "FreightDelivery" | "ColdChainTemp";
  threshold_label: string;
  threshold_bps: number;
  rebate_bps_per_unit: number;
  collateral: string;
  rebated: string;
  last_nonce: number;
  start_time: number;
  end_time: number;
  status: "Active" | "Settled";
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
  ledger: number;
  contract_id: string;
  event_type: string;
  payload_json: string;
  created_at: number;
}

export class SlaStore {
  public readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.migrate();
    this.seedDemoData();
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
    `);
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
      "GPROVIDERCLOUD1SLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
      "GCLIENTFINTECH1SLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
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
      "GPROVIDERPHARMA2SLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
      "GCLIENTHOSPITAL2SLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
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
      "GPROVIDERFREIGHT3SLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
      "GCLIENTRETAIL3SLAGUARDXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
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
    ledger: number;
    contractId: string;
    eventType: string;
    payload: unknown;
  }): ChainEventRow {
    const now = Math.floor(Date.now() / 1000);
    const res = this.db
      .prepare(
        "INSERT INTO chain_events (ledger, contract_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        input.ledger,
        input.contractId,
        input.eventType,
        JSON.stringify(input.payload),
        now,
      );
    return this.db
      .prepare("SELECT * FROM chain_events WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as unknown as ChainEventRow;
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

  close(): void {
    this.db.close();
  }
}
