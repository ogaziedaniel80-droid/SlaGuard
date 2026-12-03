import { buildServer } from "./server.js";

async function main() {
  const { app, indexer, telemetryWorker, config } = await buildServer();
  indexer.start();
  telemetryWorker.start();
  await app.listen({ port: config.port, host: "0.0.0.0" });
  console.log(`SlaGuard API listening on http://localhost:${config.port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
