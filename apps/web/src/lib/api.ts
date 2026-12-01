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
  indexer: {
    mode: "soroban-rpc" | "sandbox";
    running: boolean;
    lastLedger: number;
    slaVaultContractId: string;
  };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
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
  getSlas: () => requestJson<{ slas: SlaAgreement[] }>("/api/slas"),
  createSla: (payload: {
    title: string;
    provider: string;
    client: string;
    oracleId: number;
    metricType: "CloudUptime" | "FreightDelivery" | "ColdChainTemp";
    thresholdLabel: string;
    thresholdBps: number;
    rebateBpsPerUnit: number;
    collateralStroops: string;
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
  simulateBreach: (id: number, breachUnits: number, observedValue: string) =>
    requestJson<{
      rebate: Rebate;
      sla: SlaAgreement;
      attestation: Record<string, unknown>;
    }>(`/api/slas/${id}/simulate-breach`, {
      method: "POST",
      body: JSON.stringify({ breachUnits, observedValue }),
    }),
  releaseCollateral: (id: number, forceEnd = false) =>
    requestJson<{ sla: SlaAgreement; releasedAmountStroops: string }>(
      `/api/slas/${id}/release`,
      {
        method: "POST",
        body: JSON.stringify({ forceEnd }),
      },
    ),
  getRebates: () => requestJson<{ rebates: Rebate[] }>("/api/rebates"),
  getEvents: () => requestJson<{ events: ChainEvent[] }>("/api/events"),
};
