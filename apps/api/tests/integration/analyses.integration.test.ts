import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestContext,
  registerAndAuthenticate,
  resetAppDatabase,
} from './testApp.js';

const TARGET_DB_URL =
  process.env.TEST_TARGET_DATABASE_URL ?? 'postgresql://partish@localhost:5432/queryn_test_target';

describe('Analyses end-to-end execution, plan parsing, safety, and ownership integration', () => {
  const { app, pool } = createTestContext();
  const targetAdminPool = new Pool({ connectionString: TARGET_DB_URL });

  beforeAll(async () => {
    await targetAdminPool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'queryn_readonly_test') THEN
          CREATE ROLE queryn_readonly_test WITH LOGIN PASSWORD 'queryn_test_ro_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE;
        END IF;
      END $$;
    `);
    await targetAdminPool.query(
      'GRANT CONNECT ON DATABASE queryn_test_target TO queryn_readonly_test',
    );
    await targetAdminPool.query('GRANT USAGE ON SCHEMA public TO queryn_readonly_test');

    await targetAdminPool.query(`
      CREATE TABLE IF NOT EXISTS sample_users (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL,
        plan_tier TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sample_orders (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES sample_users(id),
        amount_cents INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sample_orders_user_id ON sample_orders(user_id);
      TRUNCATE TABLE sample_orders, sample_users RESTART IDENTITY;
      INSERT INTO sample_users (email, plan_tier)
      SELECT 'user' || g || '@example.com', CASE WHEN g % 2 = 0 THEN 'pro' ELSE 'free' END
      FROM generate_series(1, 500) AS g;
      INSERT INTO sample_orders (user_id, amount_cents)
      SELECT ((g - 1) % 500) + 1, (g * 100)
      FROM generate_series(1, 1500) AS g;
      ANALYZE sample_users;
      ANALYZE sample_orders;
    `);

    await targetAdminPool.query(
      'GRANT SELECT ON sample_users, sample_orders TO queryn_readonly_test',
    );
  });

  beforeEach(async () => {
    await resetAppDatabase(pool);
  });

  afterAll(async () => {
    await pool.end();
    await targetAdminPool.end();
  });

  async function createTargetConnection(
    agent: Awaited<ReturnType<typeof registerAndAuthenticate>>['agent'],
    csrfToken: string,
  ): Promise<string> {
    const res = await agent
      .post('/api/v1/connections')
      .set('X-CSRF-Token', csrfToken)
      .send({
        name: 'Target Analytical DB',
        host: '127.0.0.1',
        port: 5432,
        databaseName: 'queryn_test_target',
        username: 'queryn_readonly_test',
        password: 'queryn_test_ro_pw',
        sslMode: 'disable',
      });
    expect(res.status).toBe(201);
    return res.body.data.connection.id as string;
  }

  it('analyzes Seq Scan, Index Scan, JOIN, and CTE queries against real PostgreSQL and persists plans', async () => {
    const userA = await registerAndAuthenticate(app, 'analyst-a@example.com');
    const userB = await registerAndAuthenticate(app, 'analyst-b@example.com');
    const connectionId = await createTargetConnection(userA.agent, userA.csrfToken);

    // 1. Sequential scan / aggregate query
    const seqRes = await userA.agent
      .post('/api/v1/analyses')
      .set('X-CSRF-Token', userA.csrfToken)
      .send({
        connectionId,
        query: "SELECT plan_tier, COUNT(*) FROM sample_users WHERE email LIKE '%@example.com' GROUP BY plan_tier",
      });

    expect(seqRes.status).toBe(201);
    const seqAnalysis = seqRes.body.data.analysis;
    expect(seqAnalysis.normalizedPlan.hasAnalyzeMetrics).toBe(true);
    expect(seqAnalysis.normalizedPlan.summary.hasBuffers).toBe(true);
    expect(seqAnalysis.databaseVersion).toContain('PostgreSQL');
    expect(seqAnalysis.rawPlan.Plan).toBeTruthy();

    // 2. Index lookup + JOIN + CTE query
    const cteRes = await userA.agent
      .post('/api/v1/analyses')
      .set('X-CSRF-Token', userA.csrfToken)
      .send({
        connectionId,
        query: `
          WITH target_user AS (
            SELECT id, email FROM sample_users WHERE id = 42
          )
          SELECT u.email, o.amount_cents
          FROM target_user u
          JOIN sample_orders o ON o.user_id = u.id
        `,
      });

    expect(cteRes.status).toBe(201);
    const cteAnalysis = cteRes.body.data.analysis;
    expect(cteAnalysis.normalizedPlan.summary.nodeCount).toBeGreaterThanOrEqual(2);

    // List owned analyses
    const listRes = await userA.agent.get('/api/v1/analyses');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.total).toBe(2);
    expect(listRes.body.data.analyses).toHaveLength(2);

    // Cross-user isolation
    const crossGet = await userB.agent.get(`/api/v1/analyses/${cteAnalysis.id}`);
    expect(crossGet.status).toBe(404);

    const crossDel = await userB.agent
      .delete(`/api/v1/analyses/${cteAnalysis.id}`)
      .set('X-CSRF-Token', userB.csrfToken);
    expect(crossDel.status).toBe(404);

    // Deleting connection preserves analysis history (ON DELETE SET NULL + connectionLabel)
    const delConn = await userA.agent
      .delete(`/api/v1/connections/${connectionId}`)
      .set('X-CSRF-Token', userA.csrfToken);
    expect(delConn.status).toBe(200);

    const afterConnDel = await userA.agent.get(`/api/v1/analyses/${cteAnalysis.id}`);
    expect(afterConnDel.status).toBe(200);
    expect(afterConnDel.body.data.analysis.connectionId).toBeNull();
    expect(afterConnDel.body.data.analysis.connectionLabel).toBe('Target Analytical DB');

    // User A can delete their own analysis
    const delAnalysis = await userA.agent
      .delete(`/api/v1/analyses/${cteAnalysis.id}`)
      .set('X-CSRF-Token', userA.csrfToken);
    expect(delAnalysis.status).toBe(200);
  });

  it('rejects unsafe SQL and handles target query errors cleanly', async () => {
    const user = await registerAndAuthenticate(app, 'safety@example.com');
    const connectionId = await createTargetConnection(user.agent, user.csrfToken);

    const unsafe = await user.agent
      .post('/api/v1/analyses')
      .set('X-CSRF-Token', user.csrfToken)
      .send({
        connectionId,
        query: 'WITH d AS (DELETE FROM sample_orders RETURNING id) SELECT * FROM d',
      });
    expect(unsafe.status).toBe(422);
    expect(unsafe.body.error.code).toBe('UNSUPPORTED_SQL');

    const missingTable = await user.agent
      .post('/api/v1/analyses')
      .set('X-CSRF-Token', user.csrfToken)
      .send({
        connectionId,
        query: 'SELECT * FROM table_that_does_not_exist',
      });
    expect(missingTable.status).toBe(502);
    expect(missingTable.body.error.code).toBe('TARGET_QUERY_FAILED');
  });

  it('enforces statement timeout (504) and concurrency limits (429)', async () => {
    const strictCtx = createTestContext({
      QUERY_TIMEOUT_MS: '150',
      MAX_CONCURRENT_ANALYSES: '1',
    });
    try {
      await resetAppDatabase(strictCtx.pool);
      const user = await registerAndAuthenticate(strictCtx.app, 'timeout@example.com');
      const connectionId = await createTargetConnection(user.agent, user.csrfToken);

      // Fire two slow queries concurrently: one should hit concurrency limit (429),
      // the active one should hit PostgreSQL statement_timeout (504).
      const req1 = user.agent
        .post('/api/v1/analyses')
        .set('X-CSRF-Token', user.csrfToken)
        .send({
          connectionId,
          query: 'SELECT pg_sleep(1.5)',
        });

      const req2 = user.agent
        .post('/api/v1/analyses')
        .set('X-CSRF-Token', user.csrfToken)
        .send({
          connectionId,
          query: 'SELECT pg_sleep(1.5)',
        });

      const [res1, res2] = await Promise.all([req1, req2]);
      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([429, 504]);
    } finally {
      await strictCtx.pool.end();
    }
  });
});
