import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import { loadConfig, type AppConfig } from "./config.js";
import { SlaStore } from "./db.js";
import { SorobanIndexer } from "./indexer.js";
import { processAttestation, registerSlaRoutes } from "./routes/sla.js";
import { TelemetryOracleWorker } from "./telemetry.js";

export interface BuiltServer {
  app: FastifyInstance;
  store: SlaStore;
  indexer: SorobanIndexer;
  telemetryWorker: TelemetryOracleWorker;
  config: AppConfig;
}

export async function buildServer(
  overrides: Partial<AppConfig> = {},
): Promise<BuiltServer> {
  const config = loadConfig(overrides);
  const store = new SlaStore(config.dbPath, {
    seedDemo: config.seedDemo,
  });
  const indexer = new SorobanIndexer(store, config);
  const telemetryWorker = new TelemetryOracleWorker(store, config, (sla, att) =>
    processAttestation(store, indexer, config, sla, att),
  );

  const app = Fastify({ logger: process.env.NODE_ENV !== "test" });
  const origin =
    config.corsOrigin === "*"
      ? true
      : config.corsOrigin.split(",").map((s) => s.trim());
  await app.register(cors, { origin });

  registerSlaRoutes(app, store, indexer, config, telemetryWorker);

  app.addHook("onClose", async () => {
    telemetryWorker.stop();
    indexer.stop();
    store.close();
  });

  return { app, store, indexer, telemetryWorker, config };
}
