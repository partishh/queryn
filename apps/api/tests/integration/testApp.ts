import { randomBytes } from 'node:crypto';
import type { Express } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv, type AppConfig } from '../../src/config/env.js';
import { createLogger } from '../../src/utils/logger.js';

export const TEST_APP_DB_URL =
  process.env.TEST_APP_DATABASE_URL ?? 'postgresql://partish@localhost:5432/queryn_test_app';

export function buildTestConfig(overrides: Partial<Record<string, string>> = {}): AppConfig {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '4000',
    APP_DATABASE_URL: TEST_APP_DB_URL,
    SESSION_SECRET: randomBytes(32).toString('hex'),
    SESSION_TTL_SECONDS: '3600',
    COOKIE_SECURE: 'false',
    APP_ORIGIN: 'http://localhost:5173',
    CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CREDENTIAL_KEY_VERSION: '1',
    MAX_QUERY_LENGTH: '20000',
    QUERY_TIMEOUT_MS: '2000',
    TARGET_CONNECT_TIMEOUT_MS: '3000',
    MAX_CONCURRENT_ANALYSES: '2',
    ALLOW_PRIVATE_TARGETS: 'true',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}

export function createTestContext(overrides: Partial<Record<string, string>> = {}): {
  app: Express;
  pool: Pool;
  config: AppConfig;
} {
  const config = buildTestConfig(overrides);
  const pool = new Pool({ connectionString: config.APP_DATABASE_URL });
  const logger = createLogger('silent');
  const app = createApp({ config, pool, logger });
  return { app, pool, config };
}

export async function resetAppDatabase(pool: Pool): Promise<void> {
  await pool.query('TRUNCATE TABLE comparisons, analyses, connections, sessions, users CASCADE');
}

export function extractCookieValue(setCookieHeader: string[] | string | undefined, name: string): string | null {
  if (!setCookieHeader) return null;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const cookie of list) {
    const [pair] = cookie.split(';');
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const k = pair.slice(0, eqIdx).trim();
    const v = pair.slice(eqIdx + 1).trim();
    if (k === name) return v;
  }
  return null;
}

export async function registerAndAuthenticate(
  app: Express,
  email: string,
  password = 'StrongPassword123!',
): Promise<{
  agent: ReturnType<typeof request.agent>;
  csrfToken: string;
  userId: string;
}> {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/register').send({ email, password });
  if (res.status !== 201) {
    throw new Error(`Expected 201 on register, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return {
    agent,
    csrfToken: res.body.data.csrfToken as string,
    userId: res.body.data.user.id as string,
  };
}
