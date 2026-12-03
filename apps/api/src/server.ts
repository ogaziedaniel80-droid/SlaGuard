import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import { loadConfig, type AppConfig } from "./config.js";
import { SlaStore } from "./db.js";
import { SorobanIndexer } from "./indexer.js";
import { registerSlaRoutes } from "./routes/sla.js";

export interface BuiltServer {
  app: FastifyInstance;
  store: SlaStore;
  indexer: SorobanIndexer;
  config: AppConfig;
}

export async function buildServer(
  overrides: Partial<AppConfig> = {},
): Promise<BuiltServer> {
  const config = loadConfig(overrides);
  const store = new SlaStore(config.dbPath, {
    seedDemo: !config.slaVaultContractId && process.env.NODE_ENV !== "production",
  });
  const indexer = new SorobanIndexer(store, config);

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  registerSlaRoutes(app, store, indexer, config);

  app.addHook("onClose", async () => {
    indexer.stop();
    store.close();
  });

  return { app, store, indexer, config };
}
