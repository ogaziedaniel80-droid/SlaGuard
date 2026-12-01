export interface AppConfig {
  port: number;
  dbPath: string;
  sorobanRpcUrl: string;
  oracleRegistryContractId: string;
  slaVaultContractId: string;
  tokenContractId: string;
  domainId: string;
  networkPassphrase: string;
  feeBps: number;
  indexerPollMs: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: Number(process.env.PORT ?? 4020),
    dbPath: process.env.DB_PATH ?? "./slaguard.db",
    sorobanRpcUrl:
      process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org",
    oracleRegistryContractId: process.env.ORACLE_REGISTRY_CONTRACT_ID ?? "",
    slaVaultContractId: process.env.SLA_VAULT_CONTRACT_ID ?? "",
    tokenContractId: process.env.TOKEN_CONTRACT_ID ?? "",
    domainId:
      process.env.DOMAIN_ID ??
      "534c4147554152445f5354454c4c41525f544553544e45545f56315f30303031",
    networkPassphrase:
      process.env.NETWORK_PASSPHRASE ?? "Test SDF Network ; September 2015",
    feeBps: Number(process.env.FEE_BPS ?? 100),
    indexerPollMs: Number(process.env.INDEXER_POLL_MS ?? 5000),
    ...overrides,
  };
}
