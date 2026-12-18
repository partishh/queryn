import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Pool } from 'pg';
import type { AppConfig } from './config/env.js';
import { checkDatabaseHealth } from './database/pool.js';
import { createRequireAuth } from './middleware/auth.js';
import { createRequireCsrf } from './middleware/csrf.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createAnalysesRouter } from './modules/analyses/analyses.routes.js';
import { AnalysesService } from './modules/analyses/analyses.service.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createConnectionsRouter } from './modules/connections/connections.routes.js';
import { ConnectionsService } from './modules/connections/connections.service.js';
import type { Logger } from './utils/logger.js';

export interface AppDependencies {
  config: AppConfig;
  pool: Pool;
  logger: Logger;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();
  const { config, pool, logger } = deps;

  app.disable('x-powered-by');
  app.use(requestIdMiddleware);
  app.use(helmet());
  app.use(
    cors({
      origin: config.APP_ORIGIN,
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());

  app.get('/health', (_req, res) => {
    res.status(200).json({
      success: true,
      data: { status: 'ok' },
    });
  });

  app.get('/ready', async (_req, res) => {
    const dbReady = await checkDatabaseHealth(pool);
    if (!dbReady) {
      res.status(503).json({
        success: false,
        error: {
          code: 'DATABASE_CONNECTION_FAILED',
          message: 'Application database is not ready.',
          requestId: res.getHeader('X-Request-Id') ?? 'unknown',
        },
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: { status: 'ready' },
    });
  });

  const authService = new AuthService(pool, config.SESSION_SECRET, config.SESSION_TTL_SECONDS);
  const requireAuth = createRequireAuth(authService);
  const requireCsrf = createRequireCsrf(config.APP_ORIGIN);

  const connectionsService = new ConnectionsService(
    pool,
    {
      activeVersion: config.CREDENTIAL_KEY_VERSION,
      activeKey: config.CREDENTIAL_ENCRYPTION_KEY,
      previousKeys: config.CREDENTIAL_ENCRYPTION_KEYS_PREVIOUS,
    },
    {
      allowPrivateTargets: config.ALLOW_PRIVATE_TARGETS,
      allowedTargetHosts: config.ALLOWED_TARGET_HOSTS,
      allowedTargetPorts: config.ALLOWED_TARGET_PORTS,
    },
    config.TARGET_CONNECT_TIMEOUT_MS,
  );

  app.use(
    '/api/v1/auth',
    createAuthRouter({
      authService,
      requireAuth,
      requireCsrf,
      cookieSecure: config.COOKIE_SECURE,
      sessionTtlSeconds: config.SESSION_TTL_SECONDS,
      appOrigin: config.APP_ORIGIN,
    }),
  );

  const analysesService = new AnalysesService(pool, connectionsService, {
    maxQueryLength: config.MAX_QUERY_LENGTH,
    queryTimeoutMs: config.QUERY_TIMEOUT_MS,
    connectTimeoutMs: config.TARGET_CONNECT_TIMEOUT_MS,
    maxConcurrentAnalyses: config.MAX_CONCURRENT_ANALYSES,
  });

  app.use(
    '/api/v1/connections',
    createConnectionsRouter({
      connectionsService,
      requireAuth,
      requireCsrf,
    }),
  );

  app.use(
    '/api/v1/analyses',
    createAnalysesRouter({
      analysesService,
      requireAuth,
      requireCsrf,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
