export type MetricTypeName =
  | "CloudUptime"
  | "FreightDelivery"
  | "ColdChainTemp"
  | "CustomBelow"
  | "CustomAbove";
export type SlaStatusName = "Active" | "Settled" | "Cancelled";
export type RebateStatusName = "Pending" | "Finalized" | "Disputed" | "Rejected";

export interface OnChainSla {
  id: bigint;
  provider: string;
  client: string;
  oracle_ids: bigint[];
  quorum: number;
  metric_type: unknown;
  threshold_bps: number;
  rebate_bps_per_unit: number;
  collateral: bigint;
  rebated: bigint;
  pending_rebated: bigint;
  yield_shares: bigint;
  active_disputes: number;
  dispute_window_secs: bigint;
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
  yield_vault?: string | null;
}

export interface OnChainOracle {
  id: bigint;
  owner: string;
  name: string;
  category: string;
  pubkey: Uint8Array;
  active: boolean;
  staked_amount: bigint;
  slashed_amount: bigint;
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

export interface OracleSignatureEntry {
  oracleId: string | number | bigint;
  signature: string;
}

export interface QuorumBreachAttestation {
  domainId: string;
  slaId: string;
  breachUnits: number;
  observedValue: string;
  nonce: string;
  attestedAt: string;
  oracleSignatures: OracleSignatureEntry[];
}

export interface OracleKeypair {
  privateKeyHex: string;
  publicKeyHex: string;
}
