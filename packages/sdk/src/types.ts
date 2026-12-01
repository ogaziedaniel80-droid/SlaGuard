export type MetricTypeName = "CloudUptime" | "FreightDelivery" | "ColdChainTemp";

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
