import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import {
  createTestContext,
  registerAndAuthenticate,
  resetAppDatabase,
} from './testApp.js';

const TARGET_DB_URL =
  process.env.TEST_TARGET_DATABASE_URL ?? 'postgresql://partish@localhost:5432/queryn_test_target';

describe('Connections CRUD, security, and connectivity integration', () => {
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
  });

  beforeEach(async () => {
    await resetAppDatabase(pool);
  });

  afterAll(async () => {
    await pool.end();
    await targetAdminPool.end();
  });

  it('supports connection CRUD, never returns stored password, and isolates ownership', async () => {
    const userA = await registerAndAuthenticate(app, 'owner-a@example.com');
    const userB = await registerAndAuthenticate(app, 'owner-b@example.com');

    const createRes = await userA.agent
      .post('/api/v1/connections')
      .set('X-CSRF-Token', userA.csrfToken)
      .send({
        name: 'Local Test Target',
        host: '127.0.0.1',
        port: 5432,
        databaseName: 'queryn_test_target',
        username: 'queryn_readonly_test',
        password: 'queryn_test_ro_pw',
        sslMode: 'disable',
      });

    expect(createRes.status).toBe(201);
    const conn = createRes.body.data.connection;
    expect(conn.name).toBe('Local Test Target');
    expect(conn.password).toBeUndefined();
    expect(conn.encryptedCredentials).toBeUndefined();
    expect(JSON.stringify(createRes.body)).not.toContain('queryn_test_ro_pw');

    // User A can list and read
    const listRes = await userA.agent.get('/api/v1/connections');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.connections).toHaveLength(1);

    const getRes = await userA.agent.get(`/api/v1/connections/${conn.id}`);
    expect(getRes.status).toBe(200);
    expect(JSON.stringify(getRes.body)).not.toContain('queryn_test_ro_pw');

    // User B cannot read, update, test, or delete User A's connection (returns 404 to prevent enumeration)
    const crossGet = await userB.agent.get(`/api/v1/connections/${conn.id}`);
    expect(crossGet.status).toBe(404);

    const crossPatch = await userB.agent
      .patch(`/api/v1/connections/${conn.id}`)
      .set('X-CSRF-Token', userB.csrfToken)
      .send({ name: 'Hijacked' });
    expect(crossPatch.status).toBe(404);

    const crossTest = await userB.agent
      .post(`/api/v1/connections/${conn.id}/test`)
      .set('X-CSRF-Token', userB.csrfToken);
    expect(crossTest.status).toBe(404);

    const crossDelete = await userB.agent
      .delete(`/api/v1/connections/${conn.id}`)
      .set('X-CSRF-Token', userB.csrfToken);
    expect(crossDelete.status).toBe(404);

    // User A updates connection
    const patchRes = await userA.agent
      .patch(`/api/v1/connections/${conn.id}`)
      .set('X-CSRF-Token', userA.csrfToken)
      .send({ name: 'Updated Target Name' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.connection.name).toBe('Updated Target Name');

    // User A deletes connection
    const delRes = await userA.agent
      .delete(`/api/v1/connections/${conn.id}`)
      .set('X-CSRF-Token', userA.csrfToken);
    expect(delRes.status).toBe(200);

    const afterDelete = await userA.agent.get(`/api/v1/connections/${conn.id}`);
    expect(afterDelete.status).toBe(404);
  });

  it('tests real PostgreSQL connectivity and masks invalid credential failures', async () => {
    const user = await registerAndAuthenticate(app, 'conn-test@example.com');

    const validConnRes = await user.agent
      .post('/api/v1/connections')
      .set('X-CSRF-Token', user.csrfToken)
      .send({
        name: 'Valid PG Target',
        host: '127.0.0.1',
        port: 5432,
        databaseName: 'queryn_test_target',
        username: 'queryn_readonly_test',
        password: 'queryn_test_ro_pw',
        sslMode: 'disable',
      });
    const validId = validConnRes.body.data.connection.id as string;

    const testOk = await user.agent
      .post(`/api/v1/connections/${validId}/test`)
      .set('X-CSRF-Token', user.csrfToken);

    expect(testOk.status).toBe(200);
    expect(testOk.body.data.reachable).toBe(true);
    expect(testOk.body.data.databaseVersion).toContain('PostgreSQL');
    expect(testOk.body.data.testedAt).toBeTruthy();

    // Verify lastTestedAt was persisted
    const fetched = await user.agent.get(`/api/v1/connections/${validId}`);
    expect(fetched.body.data.connection.lastTestedAt).toBeTruthy();

    // Invalid credentials/role connection (fails even under local trust auth)
    const badConnRes = await user.agent
      .post('/api/v1/connections')
      .set('X-CSRF-Token', user.csrfToken)
      .send({
        name: 'Invalid Role Target',
        host: '127.0.0.1',
        port: 5432,
        databaseName: 'queryn_test_target',
        username: 'nonexistent_queryn_role',
        password: 'wrong_password_123',
        sslMode: 'disable',
      });
    const badId = badConnRes.body.data.connection.id as string;

    const testFail = await user.agent
      .post(`/api/v1/connections/${badId}/test`)
      .set('X-CSRF-Token', user.csrfToken);

    expect(testFail.status).toBe(502);
    expect(testFail.body.error.code).toBe('DATABASE_CONNECTION_FAILED');
    expect(JSON.stringify(testFail.body)).not.toContain('wrong_password_123');
  });

  it('blocks private/SSRF targets when ALLOW_PRIVATE_TARGETS is false', async () => {
    const strictCtx = createTestContext({ ALLOW_PRIVATE_TARGETS: 'false' });
    try {
      await resetAppDatabase(strictCtx.pool);
      const strictUser = await registerAndAuthenticate(strictCtx.app, 'ssrf@example.com');

      const res = await strictUser.agent
        .post('/api/v1/connections')
        .set('X-CSRF-Token', strictUser.csrfToken)
        .send({
          name: 'Blocked Localhost',
          host: '127.0.0.1',
          port: 5432,
          databaseName: 'queryn_test_target',
          username: 'queryn_readonly_test',
          password: 'queryn_test_ro_pw',
          sslMode: 'disable',
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('NETWORK_POLICY_VIOLATION');

      // Also reject request if unauthenticated
      const unauth = await request(strictCtx.app).get('/api/v1/connections');
      expect(unauth.status).toBe(401);
    } finally {
      await strictCtx.pool.end();
    }
  });
});
