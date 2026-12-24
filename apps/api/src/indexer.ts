import {
  fetchOnChainOracle,
  fetchOnChainOracleCount,
  fetchOnChainSla,
  fetchOnChainSlaCount,
  normalizeMetricType,
  normalizeSlaStatus,
} from "@slaguard/sdk/soroban";
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import type { AppConfig } from "./config.js";
import type { SlaStore } from "./db.js";

export interface IndexerStatus {
  mode: "soroban-rpc" | "sandbox";
  running: boolean;
  lastLedger: number;
  slaVaultContractId: string;
  lastPollAt: number | null;
  lastError: string | null;
}

export interface RawSorobanEvent {
  id?: string;
  txHash?: string;
  ledger: number;
  contractId: string;
  topic?: string[];
  value?: unknown;
}

function tryDecodeScValBase64(item: unknown): unknown {
  if (typeof item !== "string") return item;
  try {
    return scValToNative(xdr.ScVal.fromXDR(item, "base64"));
  } catch {
    return item;
  }
}

export function normalizeForJson(val: unknown): unknown {
  if (typeof val === "bigint") return val.toString();
  if (val instanceof Uint8Array) return Buffer.from(val).toString("hex");
  if (Array.isArray(val)) return val.map(normalizeForJson);
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = normalizeForJson(v);
    }
    return out;
  }
  return val;
}

export function decodeSorobanEvent(ev: RawSorobanEvent): {
  eventId?: string;
  txHash: string;
  ledger: number;
  contractId: string;
  eventType: string;
  topics: string[];
  payload: unknown;
} {
  const decodedTopics = (ev.topic ?? []).map((t) =>
    String(normalizeForJson(tryDecodeScValBase64(t))),
  );
  const decodedValue = normalizeForJson(tryDecodeScValBase64(ev.value));
  return {
    eventId: ev.id,
    txHash: ev.txHash ?? "",
    ledger: ev.ledger,
    contractId: ev.contractId,
    eventType: decodedTopics.join(":") || "contract_event",
    topics: decodedTopics,
    payload: decodedValue,
  };
}

export class SorobanIndexer {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastPollAt: number | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly store: SlaStore,
    private readonly config: AppConfig,
  ) {}

  private get hasOnChainContract(): boolean {
    return Boolean(this.config.slaVaultContractId || this.config.oracleRegistryContractId);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (!this.hasOnChainContract) return;
    if (this.store.getIndexerCursor("backfilled") !== "1") {
      void this.backfillFromChain();
    }
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.config.indexerPollMs);
    void this.pollOnce();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus(): IndexerStatus {
    const cursor = Number(this.store.getIndexerCursor("last_ledger") ?? "0");
    return {
      mode: this.hasOnChainContract ? "soroban-rpc" : "sandbox",
      running: this.running,
      lastLedger: cursor,
      slaVaultContractId:
        this.config.slaVaultContractId || "sandbox-local-sla-vault",
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
    };
  }

  recordLocalEvent(eventType: string, payload: unknown): void {
    const current = Number(this.store.getIndexerCursor("sandbox_last_ledger") ?? "1000");
    const nextLedger = current + 1;
    this.store.setIndexerCursor("sandbox_last_ledger", String(nextLedger));
    this.store.insertChainEvent({
      ledger: nextLedger,
      contractId:
        this.config.slaVaultContractId || "CA_SANDBOX_SLA_VAULT",
      eventType,
      payload,
    });
  }

  projectDecodedEvent(decoded: {
    eventId?: string;
    txHash?: string;
    ledger: number;
    contractId: string;
    eventType: string;
    topics?: string[];
    payload: unknown;
  }): boolean {
    const { inserted } = this.store.insertChainEvent({
      eventId: decoded.eventId,
      txHash: decoded.txHash,
      ledger: decoded.ledger,
      contractId: decoded.contractId,
      eventType: decoded.eventType,
      payload: decoded.payload,
    });
    if (!inserted) return false;

    const parts = decoded.topics ?? decoded.eventType.split(":");
    const prefix = parts.slice(0, 2).join(":");
    const p = (decoded.payload ?? {}) as Record<string, unknown>;
    const topicId = Number(parts[2] ?? 0);

    switch (prefix) {
      case "ora:new":
        if (topicId > 0) {
          this.store.projectOracleRegistered({
            id: topicId,
            name: String(p.name ?? `Oracle #${topicId}`),
            category: String(p.category ?? "CloudUptime"),
            pubkey: String(p.pubkey ?? ""),
          });
        }
        break;
      case "ora:key":
        if (topicId > 0) {
          this.store.projectOracleKeyRotated({
            id: topicId,
            pubkey: String(p.new_pubkey ?? ""),
          });
        }
        break;
      case "ora:status":
        if (topicId > 0) {
          this.store.projectOracleStatus({
            id: topicId,
            active: Boolean(p.active),
          });
        }
        break;
      case "sla:new":
        if (topicId > 0) {
          this.store.projectSlaCreated({
            id: topicId,
            provider: String(p.provider ?? ""),
            client: String(p.client ?? ""),
            oracleId: Array.isArray(p.oracle_ids) && p.oracle_ids.length > 0
              ? Number(p.oracle_ids[0])
              : Number(p.oracle_id ?? 1),
            metricType:
              p.metric_type !== undefined ? normalizeMetricType(p.metric_type) : undefined,
            thresholdBps:
              p.threshold_bps !== undefined ? Number(p.threshold_bps) : undefined,
            collateral: String(p.collateral ?? "0"),
            rebateBpsPerUnit: Number(p.rebate_bps_per_unit ?? 0),
            startTime: Number(p.start_time ?? 0),
            endTime: Number(p.end_time ?? 0),
          });
        }
        break;
      case "sla:topup":
        if (topicId > 0) {
          this.store.projectCollateralToppedUp({
            slaId: topicId,
            newCollateral: String(p.new_collateral ?? "0"),
          });
        }
        break;
      case "sla:rebate":
        if (topicId > 0) {
          this.store.projectRebateDisbursed({
            slaId: topicId,
            client: String(p.client ?? ""),
            breachUnits: Number(p.breach_units ?? 0),
            observedValue: String(p.observed_value ?? "0"),
            nonce: Number(p.nonce ?? 0),
            payout: String(p.payout ?? "0"),
            fee: String(p.fee ?? "0"),
            totalRebated: String(p.total_rebated ?? "0"),
            txHash: decoded.txHash ?? "",
          });
        }
        break;
      case "sla:release":
        if (topicId > 0) {
          this.store.projectCollateralReleased({
            slaId: topicId,
            totalRebated: String(p.total_rebated ?? "0"),
          });
        }
        break;
      case "sla:cancel":
        if (topicId > 0) {
          this.store.projectSlaCancelled({ slaId: topicId });
        }
        break;
    }
    return true;
  }

  async hydrateSlaFromChain(slaId: number): Promise<void> {
    if (!this.config.slaVaultContractId) return;
    try {
      const onChain = await fetchOnChainSla({
        rpcUrl: this.config.sorobanRpcUrl,
        networkPassphrase: this.config.networkPassphrase,
        vaultContractId: this.config.slaVaultContractId,
        slaId,
      });
      this.store.projectSlaCreated({
        id: Number(onChain.id),
        provider: String(onChain.provider),
        client: String(onChain.client),
        oracleId: Array.isArray(onChain.oracle_ids) && onChain.oracle_ids.length > 0
          ? Number(onChain.oracle_ids[0])
          : 1,
        metricType: normalizeMetricType(onChain.metric_type),
        thresholdBps: Number(onChain.threshold_bps),
        collateral: String(onChain.collateral),
        rebated: String(onChain.rebated),
        lastNonce: Number(onChain.last_nonce),
        rebateBpsPerUnit: Number(onChain.rebate_bps_per_unit),
        startTime: Number(onChain.start_time),
        endTime: Number(onChain.end_time),
        status: normalizeSlaStatus(onChain.status),
      });
    } catch {
      // Ignore transient RPC hydration errors
    }
  }

  async backfillFromChain(): Promise<void> {
    if (!this.hasOnChainContract) return;
    try {
      if (this.config.oracleRegistryContractId) {
        const count = Number(
          await fetchOnChainOracleCount({
            rpcUrl: this.config.sorobanRpcUrl,
            networkPassphrase: this.config.networkPassphrase,
            registryContractId: this.config.oracleRegistryContractId,
          }),
        );
        for (let id = 1; id <= count; id++) {
          try {
            const o = await fetchOnChainOracle({
              rpcUrl: this.config.sorobanRpcUrl,
              networkPassphrase: this.config.networkPassphrase,
              registryContractId: this.config.oracleRegistryContractId,
              oracleId: id,
            });
            this.store.projectOracleRegistered({
              id: Number(o.id),
              name: String(o.name),
              category: String(o.category),
              pubkey: Buffer.from(o.pubkey).toString("hex"),
              active: Boolean(o.active),
            });
          } catch {
            // Skip missing/unreadable oracle
          }
        }
      }

      if (this.config.slaVaultContractId) {
        const count = Number(
          await fetchOnChainSlaCount({
            rpcUrl: this.config.sorobanRpcUrl,
            networkPassphrase: this.config.networkPassphrase,
            vaultContractId: this.config.slaVaultContractId,
          }),
        );
        for (let id = 1; id <= count; id++) {
          await this.hydrateSlaFromChain(id);
        }
      }
      this.store.setIndexerCursor("backfilled", "1");
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  private async fetchLatestLedger(): Promise<number> {
    const res = await fetch(this.config.sorobanRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLatestLedger",
      }),
    });
    if (!res.ok) throw new Error(`Soroban RPC HTTP ${res.status}`);
    const json = (await res.json()) as {
      result?: { sequence?: number };
      error?: { message?: string };
    };
    if (json.error) throw new Error(json.error.message ?? "Soroban RPC error");
    return json.result?.sequence ?? 1;
  }

  async pollOnce(): Promise<number> {
    const contractIds = [
      this.config.slaVaultContractId,
      this.config.oracleRegistryContractId,
    ].filter(Boolean);
    if (contractIds.length === 0) return 0;

    this.lastPollAt = Math.floor(Date.now() / 1000);
    let lastLedger = Number(this.store.getIndexerCursor("last_ledger") ?? "0");

    try {
      if (lastLedger <= 0) {
        const configuredStart =
          (this.config as { indexerStartLedger?: number }).indexerStartLedger ?? 0;
        if (configuredStart > 0) {
          lastLedger = configuredStart - 1;
        } else {
          const latest = await this.fetchLatestLedger();
          lastLedger = Math.max(0, latest - 1000);
        }
      }

      let cursor: string | undefined;
      let totalInserted = 0;
      let latestLedger = lastLedger;
      let maxEventLedger = lastLedger;
      let drained = false;
      const slaIdsToHydrate = new Set<number>();

      for (let page = 0; page < 10; page++) {
        const res = await fetch(this.config.sorobanRpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getEvents",
            params: {
              ...(cursor ? {} : { startLedger: lastLedger + 1 }),
              filters: [{ type: "contract", contractIds }],
              pagination: cursor ? { cursor, limit: 100 } : { limit: 100 },
            },
          }),
        });
        if (!res.ok) throw new Error(`Soroban RPC HTTP ${res.status}`);
        const json = (await res.json()) as {
          result?: {
            events?: RawSorobanEvent[];
            latestLedger?: number;
            cursor?: string;
          };
          error?: { message?: string };
        };
        if (json.error) throw new Error(json.error.message ?? "Soroban RPC error");

        const events = json.result?.events ?? [];
        for (const rawEv of events) {
          if (rawEv.ledger > maxEventLedger) {
            maxEventLedger = rawEv.ledger;
          }
          const decoded = decodeSorobanEvent(rawEv);
          if (this.projectDecodedEvent(decoded)) {
            totalInserted++;
            const parts = decoded.topics;
            if (parts.slice(0, 2).join(":") === "sla:new") {
              const p = (decoded.payload ?? {}) as Record<string, unknown>;
              if (p.metric_type === undefined || p.threshold_bps === undefined) {
                const slaId = Number(parts[2] ?? 0);
                if (slaId > 0) slaIdsToHydrate.add(slaId);
              }
            }
          }
        }
        if (json.result?.latestLedger && json.result.latestLedger > latestLedger) {
          latestLedger = json.result.latestLedger;
        }

        const nextCursor = json.result?.cursor;
        if (!nextCursor || events.length < 100) {
          drained = true;
          break;
        }
        cursor = nextCursor;
      }

      for (const slaId of slaIdsToHydrate) {
        await this.hydrateSlaFromChain(slaId);
      }

      const nextLedgerCursor = drained ? latestLedger : maxEventLedger;
      if (nextLedgerCursor > lastLedger) {
        this.store.setIndexerCursor("last_ledger", String(nextLedgerCursor));
      }
      this.lastError = null;
      return totalInserted;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return 0;
    }
  }
}
