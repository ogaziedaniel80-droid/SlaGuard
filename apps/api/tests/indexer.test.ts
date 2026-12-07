import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { SlaStore } from "../src/db.js";
import { SorobanIndexer, decodeSorobanEvent } from "../src/indexer.js";

function sym(s: string): string {
  return xdr.ScVal.scvSymbol(s).toXDR("base64");
}

function u64(n: bigint): string {
  return nativeToScVal(n, { type: "u64" }).toXDR("base64");
}

function scMap(entries: Array<[string, xdr.ScVal]>): string {
  const sorted = [...entries].sort(([a], [b]) => a.localeCompare(b));
  return xdr.ScVal.scvMap(
    sorted.map(
      ([k, v]) =>
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol(k),
          val: v,
        }),
    ),
  ).toXDR("base64");
}

describe("SorobanIndexer state projection and deduplication", () => {
  let store: SlaStore | null = null;

  afterEach(() => {
    store?.close();
    store = null;
  });

  it("projects oracle-registry and sla-vault events into SQLite idempotently", () => {
    store = new SlaStore(":memory:");
    const config = loadConfig();
    const indexer = new SorobanIndexer(store, config);

    const provider = Keypair.random().publicKey();
    const client = Keypair.random().publicKey();
    const pubkey = Buffer.alloc(32, 0x11);
    const rotatedPubkey = Buffer.alloc(32, 0x22);

    // 1. ora:new:1
    const regEv = decodeSorobanEvent({
      id: "ev-reg-1",
      txHash: "tx-reg-1",
      ledger: 500,
      contractId: "C_REG",
      topic: [sym("ora"), sym("new"), u64(1n)],
      value: scMap([
        ["name", nativeToScVal("ChainPulse", { type: "string" })],
        ["category", nativeToScVal("CloudUptime", { type: "string" })],
        ["pubkey", xdr.ScVal.scvBytes(pubkey)],
      ]),
    });
    expect(indexer.projectDecodedEvent(regEv)).toBe(true);
    // Duplicate event_id is ignored
    expect(indexer.projectDecodedEvent(regEv)).toBe(false);
    expect(store.getOracle(1)?.pubkey).toBe(pubkey.toString("hex"));

    // 2. ora:key:1
    const keyEv = decodeSorobanEvent({
      id: "ev-key-1",
      ledger: 501,
      contractId: "C_REG",
      topic: [sym("ora"), sym("key"), u64(1n)],
      value: scMap([["new_pubkey", xdr.ScVal.scvBytes(rotatedPubkey)]]),
    });
    expect(indexer.projectDecodedEvent(keyEv)).toBe(true);
    expect(store.getOracle(1)?.pubkey).toBe(rotatedPubkey.toString("hex"));

    // 3. ora:status:1
    const statEv = decodeSorobanEvent({
      id: "ev-stat-1",
      ledger: 502,
      contractId: "C_REG",
      topic: [sym("ora"), sym("status"), u64(1n)],
      value: scMap([["active", nativeToScVal(false, { type: "bool" })]]),
    });
    expect(indexer.projectDecodedEvent(statEv)).toBe(true);
    expect(store.getOracle(1)?.active).toBe(0);

    // 4. sla:new:1 (with ColdChainTemp + threshold_bps=800)
    const newSlaEv = decodeSorobanEvent({
      id: "ev-sla-1",
      ledger: 503,
      contractId: "C_VAULT",
      topic: [sym("sla"), sym("new"), u64(1n)],
      value: scMap([
        ["provider", nativeToScVal(provider, { type: "address" })],
        ["client", nativeToScVal(client, { type: "address" })],
        ["oracle_id", nativeToScVal(1n, { type: "u64" })],
        ["metric_type", nativeToScVal(["ColdChainTemp"])],
        ["threshold_bps", nativeToScVal(800, { type: "u32" })],
        ["collateral", nativeToScVal(10_000_000n, { type: "i128" })],
        ["rebate_bps_per_unit", nativeToScVal(500, { type: "u32" })],
        ["start_time", nativeToScVal(1_700_000_000n, { type: "u64" })],
        ["end_time", nativeToScVal(1_700_086_400n, { type: "u64" })],
      ]),
    });
    expect(indexer.projectDecodedEvent(newSlaEv)).toBe(true);
    expect(store.getSla(1)?.collateral).toBe("10000000");
    expect(store.getSla(1)?.metric_type).toBe("ColdChainTemp");
    expect(store.getSla(1)?.threshold_bps).toBe(800);

    // 5. sla:topup:1
    const topupEv = decodeSorobanEvent({
      id: "ev-topup-1",
      ledger: 504,
      contractId: "C_VAULT",
      topic: [sym("sla"), sym("topup"), u64(1n)],
      value: scMap([["new_collateral", nativeToScVal(15_000_000n, { type: "i128" })]]),
    });
    expect(indexer.projectDecodedEvent(topupEv)).toBe(true);
    expect(store.getSla(1)?.collateral).toBe("15000000");

    // 6. sla:rebate:1
    const rebateEv = decodeSorobanEvent({
      id: "ev-rebate-1",
      txHash: "tx-rebate-1",
      ledger: 505,
      contractId: "C_VAULT",
      topic: [sym("sla"), sym("rebate"), u64(1n)],
      value: scMap([
        ["client", nativeToScVal(client, { type: "address" })],
        ["breach_units", nativeToScVal(1, { type: "u32" })],
        ["observed_value", nativeToScVal(9850n, { type: "i64" })],
        ["nonce", nativeToScVal(1n, { type: "u64" })],
        ["payout", nativeToScVal(742_500n, { type: "i128" })],
        ["fee", nativeToScVal(7_500n, { type: "i128" })],
        ["total_rebated", nativeToScVal(750_000n, { type: "i128" })],
      ]),
    });
    expect(indexer.projectDecodedEvent(rebateEv)).toBe(true);
    expect(store.getSla(1)?.rebated).toBe("750000");
    expect(store.getSla(1)?.last_nonce).toBe(1);
    expect(store.listRebates(10).length).toBe(1);

    // 7. sla:release:1
    const relEv = decodeSorobanEvent({
      id: "ev-rel-1",
      ledger: 506,
      contractId: "C_VAULT",
      topic: [sym("sla"), sym("release"), u64(1n)],
      value: scMap([["total_rebated", nativeToScVal(750_000n, { type: "i128" })]]),
    });
    expect(indexer.projectDecodedEvent(relEv)).toBe(true);
    expect(store.getSla(1)?.status).toBe("Settled");

    // 8. sla:cancel:2
    const newSla2Ev = decodeSorobanEvent({
      id: "ev-sla-2",
      ledger: 507,
      contractId: "C_VAULT",
      topic: [sym("sla"), sym("new"), u64(2n)],
      value: scMap([
        ["provider", nativeToScVal(provider, { type: "address" })],
        ["client", nativeToScVal(client, { type: "address" })],
        ["oracle_id", nativeToScVal(1n, { type: "u64" })],
        ["collateral", nativeToScVal(5_000_000n, { type: "i128" })],
        ["rebate_bps_per_unit", nativeToScVal(200, { type: "u32" })],
        ["start_time", nativeToScVal(1_700_100_000n, { type: "u64" })],
        ["end_time", nativeToScVal(1_700_200_000n, { type: "u64" })],
      ]),
    });
    expect(indexer.projectDecodedEvent(newSla2Ev)).toBe(true);
    const cancelEv = decodeSorobanEvent({
      id: "ev-cancel-2",
      ledger: 508,
      contractId: "C_VAULT",
      topic: [sym("sla"), sym("cancel"), u64(2n)],
      value: scMap([["refunded_amount", nativeToScVal(5_000_000n, { type: "i128" })]]),
    });
    expect(indexer.projectDecodedEvent(cancelEv)).toBe(true);
    expect(store.getSla(2)?.status).toBe("Cancelled");
  });
});
