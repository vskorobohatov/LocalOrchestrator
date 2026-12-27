import path from "node:path";
import { loadConfig, loadDotEnv, ConfigError } from "./config.js";
import { buildServer } from "./api/server.js";

const rootDir = path.resolve(process.env.ORCH_ROOT_DIR ?? process.cwd());

async function main(): Promise<void> {
  loadDotEnv(path.join(rootDir, ".env"));
  let config;
  try {
    config = loadConfig(rootDir);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`config error: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }

  const app = await buildServer({ config, rootDir });
  await app.listen({ host: config.server.host, port: config.server.port });
  app.log.info(`LocalOrchestrator listening on http://${config.server.host}:${config.server.port}`);

  const shutdown = async (signal: string) => {
    app.log.info(`received ${signal}, shutting down`);
    await app.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

void main();