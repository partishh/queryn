import { createApp } from './app.js';
import { parseEnv } from './config/env.js';
import { createAppPool } from './database/pool.js';
import { createLogger } from './utils/logger.js';

function main(): void {
  const config = parseEnv(process.env);
  const logger = createLogger(config.LOG_LEVEL);
  const pool = createAppPool(config.APP_DATABASE_URL);

  const app = createApp({ config, pool, logger });
  const server = app.listen(config.PORT, () => {
    logger.info('Queryn API listening', {
      port: config.PORT,
      env: config.NODE_ENV,
    });
  });

  const shutdown = async (signal: string) => {
    logger.info('Shutdown signal received', { signal });
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main();
