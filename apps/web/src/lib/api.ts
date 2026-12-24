import { STROOPS_PER_USDC } from "@slaguard/sdk";

export interface Oracle {
  id: number;
  name: string;
  category: string;
  pubkey: string;
  active: number;
}

export interface SlaAgreement {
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
}

export interface Rebate {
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

export interface ChainEvent {
  id: number;
  ledger: number;
  contract_id: string;
  event_type: string;
  payload_json: string;
  created_at: number;
}

export interface DashboardStats {
  activeSlas: number;
  totalSlas: number;
  rebateCount: number;
  totalCollateralStroops: string;
  totalRebatedStroops: string;
  remainingCollateralStroops: string;
  domainId: string;
  networkPassphrase: string;
  oracleRegistryContractId: string;
  slaVaultContractId: string;
  tokenSymbol?: string;
  enableDemoEndpoints: boolean;
  indexer: {
    mode: "soroban-rpc" | "sandbox";
    running: boolean;
    lastLedger: number;
    slaVaultContractId: string;
  };
}

const API_KEY_STORAGE = "slaguard_api_key";

export function getApiKey(): string {
  try {
    const stored = window.localStorage.getItem(API_KEY_STORAGE);
    if (stored) return stored;
  } catch {
    // Ignore storage errors
  }
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  return env?.VITE_API_KEY ?? "";
}

export function setApiKey(key: string): void {
  try {
    if (key) {
      window.localStorage.setItem(API_KEY_STORAGE, key);
    } else {
      window.localStorage.removeItem(API_KEY_STORAGE);
    }
  } catch {
    // Ignore storage errors
  }
}

export function formatAsset(
  stroops: string | number | bigint,
  symbol = "USDC",
  decimals = 2,
): string {
  const n = Number(stroops) / Number(STROOPS_PER_USDC);
  if (symbol === "USDC") return `$${n.toFixed(decimals)}`;
  return `${n.toFixed(decimals)} ${symbol}`;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const apiKey = getApiKey();
  const res = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { "x-api-key": apiKey } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error ? JSON.stringify(err.error) : res.statusText);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getStats: () => requestJson<DashboardStats>("/api/stats"),
  getOracles: () => requestJson<{ oracles: Oracle[] }>("/api/oracles"),
  registerOracle: (payload: { name: string; category: string; pubkey: string }) =>
    requestJson<{ oracle: Oracle }>("/api/oracles", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  rotateOracleKey: (id: number, newPubkey: string) =>
    requestJson<{ oracle: Oracle }>(`/api/oracles/${id}/rotate-key`, {
      method: "POST",
      body: JSON.stringify({ newPubkey }),
    }),
  setOracleStatus: (id: number, active: boolean) =>
    requestJson<{ oracle: Oracle }>(`/api/oracles/${id}/status`, {
      method: "POST",
      body: JSON.stringify({ active }),
    }),
  getSlas: () => requestJson<{ slas: SlaAgreement[] }>("/api/slas"),
  createSla: (payload: {
    title: string;
    provider: string;
    client: string;
    oracleId: number;
    metricType: "CloudUptime" | "FreightDelivery" | "ColdChainTemp" | "CustomBelow" | "CustomAbove";
    thresholdLabel: string;
    thresholdBps: number;
    rebateBpsPerUnit: number;
    collateralStroops: string;
    startTime?: number;
    durationDays: number;
  }) =>
    requestJson<{ sla: SlaAgreement }>("/api/slas", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  topUpSla: (id: number, amountStroops: string) =>
    requestJson<{ sla: SlaAgreement }>(`/api/slas/${id}/topup`, {
      method: "POST",
      body: JSON.stringify({ amountStroops }),
    }),
  submitAttestation: (
    id: number,
    payload: {
      breachUnits: number;
      observedValue: string;
      nonce: number;
      attestedAt: number;
      signature: string;
    },
  ) =>
    requestJson<{ rebate: Rebate; sla: SlaAgreement }>(`/api/slas/${id}/attest`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  simulateBreach: (id: number, breachUnits: number, observedValue: string) =>
    requestJson<{
      rebate: Rebate;
      sla: SlaAgreement;
      attestation: Record<string, unknown>;
    }>(`/api/slas/${id}/simulate-breach`, {
      method: "POST",
      body: JSON.stringify({ breachUnits, observedValue }),
    }),
  ingestTelemetry: (slaId: number, observedValue: string, breachUnits: number) =>
    requestJson<{
      breached: boolean;
      rebate?: Rebate;
      sla?: SlaAgreement;
      attestation?: Record<string, unknown>;
    }>("/api/telemetry/ingest", {
      method: "POST",
      body: JSON.stringify({ slaId, observedValue, breachUnits }),
    }),
  releaseCollateral: (id: number, forceEnd = false) =>
    requestJson<{ sla: SlaAgreement; releasedAmountStroops: string }>(
      `/api/slas/${id}/release`,
      {
        method: "POST",
        body: JSON.stringify({ forceEnd }),
      },
    ),
  cancelSla: (id: number) =>
    requestJson<{ sla: SlaAgreement; refundedAmountStroops: string }>(
      `/api/slas/${id}/cancel`,
      { method: "POST" },
    ),
  buildCreateSlaTx: (payload: {
    provider: string;
    client: string;
    oracleId: number;
    metricType: "CloudUptime" | "FreightDelivery" | "ColdChainTemp" | "CustomBelow" | "CustomAbove";
    thresholdBps: number;
    rebateBpsPerUnit: number;
    collateralStroops: string;
    startTime?: number;
    durationDays: number;
  }) =>
    requestJson<{ xdr: string }>("/api/tx/create-sla", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  buildTopUpTx: (payload: { provider: string; slaId: number; amountStroops: string }) =>
    requestJson<{ xdr: string }>("/api/tx/topup", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  buildReleaseTx: (payload: { provider: string; slaId: number }) =>
    requestJson<{ xdr: string }>("/api/tx/release", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  buildCancelTx: (payload: { provider: string; slaId: number }) =>
    requestJson<{ xdr: string }>("/api/tx/cancel", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  buildRegisterOracleTx: (payload: {
    owner: string;
    name: string;
    category: string;
    pubkey: string;
  }) =>
    requestJson<{ xdr: string }>("/api/tx/register-oracle", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  buildRotateOracleKeyTx: (payload: {
    owner: string;
    oracleId: number;
    newPubkey: string;
  }) =>
    requestJson<{ xdr: string }>("/api/tx/rotate-oracle-key", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  buildSetOracleStatusTx: (payload: {
    caller: string;
    oracleId: number;
    active: boolean;
  }) =>
    requestJson<{ xdr: string }>("/api/tx/set-oracle-status", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  buildSubmitBreachTx: (payload: {
    submitter: string;
    slaId: number;
    breachUnits: number;
    observedValue: string;
    nonce: number;
    attestedAt: number;
    signature: string;
  }) =>
    requestJson<{ xdr: string }>("/api/tx/submit-breach", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  submitSignedTx: (signedXdr: string) =>
    requestJson<{ hash: string; status: string; ledger?: number }>("/api/tx/submit", {
      method: "POST",
      body: JSON.stringify({ signedXdr }),
    }),
  getRebates: () => requestJson<{ rebates: Rebate[] }>("/api/rebates"),
  getEvents: () => requestJson<{ events: ChainEvent[] }>("/api/events"),
};
