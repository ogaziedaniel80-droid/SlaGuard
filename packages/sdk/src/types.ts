export type MetricTypeName = "CloudUptime" | "FreightDelivery" | "ColdChainTemp";
export type SlaStatusName = "Active" | "Settled" | "Cancelled";

export interface OnChainSla {
  id: bigint;
  provider: string;
  client: string;
  oracle_id: bigint;
  metric_type: unknown;
  threshold_bps: number;
  rebate_bps_per_unit: number;
  collateral: bigint;
  rebated: bigint;
  last_nonce: bigint;
  start_time: bigint;
  end_time: bigint;
  status: unknown;
}

export interface OnChainConfig {
  admin: string;
  token: string;
  treasury: string;
  oracle_registry: string;
  fee_bps: number;
  domain_id: Uint8Array;
  paused: boolean;
}

export interface OnChainOracle {
  id: bigint;
  owner: string;
  name: string;
  category: string;
  pubkey: Uint8Array;
  active: boolean;
  created_at: bigint;
  updated_at: bigint;
}

export interface BreachAttestationInput {
  /** 32-byte domain separator (64 hex chars) */
  domainId: string;
  slaId: bigint | number;
  breachUnits: number;
  observedValue: bigint | number;
  nonce: bigint | number;
  attestedAt: bigint | number;
}

export interface SignedBreachAttestation {
  domainId: string;
  slaId: string;
  breachUnits: number;
  observedValue: string;
  nonce: string;
  attestedAt: string;
  signature: string;
}

export interface OracleKeypair {
  privateKeyHex: string;
  publicKeyHex: string;
}
