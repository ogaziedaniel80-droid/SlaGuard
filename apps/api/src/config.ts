if (process.env.NODE_ENV !== "test") {
  try {
    process.loadEnvFile?.();
  } catch {
    // .env file is optional
  }
}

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
  indexerStartLedger: number;
  relayerSecretKey: string;
  apiKey: string;
  corsOrigin: string;
  seedDemo: boolean;
  enableDemoEndpoints: boolean;
  oraclePrivateKey: string;
  telemetryPollMs: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const slaVaultContractId =
    overrides.slaVaultContractId ?? process.env.SLA_VAULT_CONTRACT_ID ?? "";
  const isProd = process.env.NODE_ENV === "production";
  const defaultSeed = !slaVaultContractId && !isProd;
  const defaultDemo = !slaVaultContractId;

  return {
    port: Number(process.env.PORT ?? 4020),
    dbPath: process.env.DB_PATH ?? "./slaguard.db",
    sorobanRpcUrl:
      process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org",
    oracleRegistryContractId: process.env.ORACLE_REGISTRY_CONTRACT_ID ?? "",
    slaVaultContractId,
    tokenContractId: process.env.TOKEN_CONTRACT_ID ?? "",
    domainId:
      process.env.DOMAIN_ID ??
      "534c4147554152445f5354454c4c41525f544553544e45545f56315f30303031",
    networkPassphrase:
      process.env.NETWORK_PASSPHRASE ?? "Test SDF Network ; September 2015",
    feeBps: Number(process.env.FEE_BPS ?? 100),
    indexerPollMs: Number(process.env.INDEXER_POLL_MS ?? 5000),
    indexerStartLedger: Number(process.env.INDEXER_START_LEDGER ?? 0),
    relayerSecretKey: process.env.RELAYER_SECRET_KEY ?? "",
    apiKey: process.env.API_KEY ?? "",
    corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
    seedDemo:
      process.env.SEED_DEMO !== undefined
        ? process.env.SEED_DEMO === "true"
        : defaultSeed,
    enableDemoEndpoints:
      process.env.ENABLE_DEMO_ENDPOINTS !== undefined
        ? process.env.ENABLE_DEMO_ENDPOINTS === "true"
        : defaultDemo,
    oraclePrivateKey: process.env.ORACLE_PRIVATE_KEY ?? "",
    telemetryPollMs: Number(process.env.TELEMETRY_POLL_MS ?? 30_000),
    ...overrides,
  };
}
