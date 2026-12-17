import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestContext,
  extractCookieValue,
  registerAndAuthenticate,
  resetAppDatabase,
} from './testApp.js';

describe('Health and Auth integration', () => {
  const { app, pool } = createTestContext();

  beforeEach(async () => {
    await resetAppDatabase(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('returns healthy and ready status', async () => {
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ success: true, data: { status: 'ok' } });

    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({ success: true, data: { status: 'ready' } });
  });

  it('registers, enforces email uniqueness, reads /me, rotates session on login, and enforces CSRF on logout', async () => {
    const registerRes = await request(app).post('/api/v1/auth/register').send({
      email: 'Alice@Example.com',
      password: 'VeryStrongPassword1!',
    });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body.success).toBe(true);
    expect(registerRes.body.data.user.email).toBe('alice@example.com');
    expect(registerRes.body.data.user.passwordHash).toBeUndefined();

    const firstSessionCookie = extractCookieValue(registerRes.headers['set-cookie'], 'queryn_session');
    const firstCsrf = registerRes.body.data.csrfToken as string;
    expect(firstSessionCookie).toBeTruthy();
    expect(firstCsrf).toBeTruthy();

    // Duplicate email (normalized) returns 409
    const dupRes = await request(app).post('/api/v1/auth/register').send({
      email: '  alice@example.com ',
      password: 'VeryStrongPassword1!',
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe('CONFLICT');

    // /me works with first session cookie
    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', [`queryn_session=${firstSessionCookie}`]);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe('alice@example.com');

    // Login with wrong password fails cleanly
    const badLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'alice@example.com',
      password: 'WrongPassword123!',
    });
    expect(badLogin.status).toBe(401);

    // Login passing prior session cookie rotates the session (invalidating old token)
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Cookie', [`queryn_session=${firstSessionCookie}`])
      .send({
        email: 'alice@example.com',
        password: 'VeryStrongPassword1!',
      });
    expect(loginRes.status).toBe(200);
    const rotatedSessionCookie = extractCookieValue(loginRes.headers['set-cookie'], 'queryn_session');
    const rotatedCsrf = loginRes.body.data.csrfToken as string;
    expect(rotatedSessionCookie).toBeTruthy();
    expect(rotatedSessionCookie).not.toBe(firstSessionCookie);

    // Old session token is now revoked
    const oldMe = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', [`queryn_session=${firstSessionCookie}`]);
    expect(oldMe.status).toBe(401);

    // Logout without CSRF token fails with 403
    const logoutNoCsrf = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', [`queryn_session=${rotatedSessionCookie}`, `queryn_csrf=${rotatedCsrf}`]);
    expect(logoutNoCsrf.status).toBe(403);
    expect(logoutNoCsrf.body.error.code).toBe('FORBIDDEN');

    // Logout with valid CSRF token succeeds and revokes session
    const logoutOk = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', [`queryn_session=${rotatedSessionCookie}`, `queryn_csrf=${rotatedCsrf}`])
      .set('X-CSRF-Token', rotatedCsrf);
    expect(logoutOk.status).toBe(200);

    const afterLogoutMe = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', [`queryn_session=${rotatedSessionCookie}`]);
    expect(afterLogoutMe.status).toBe(401);
  });

  it('rejects expired sessions', async () => {
    const { agent } = await registerAndAuthenticate(app, 'expired@example.com');
    await pool.query("UPDATE sessions SET expires_at = NOW() - INTERVAL '1 minute'");

    const meRes = await agent.get('/api/v1/auth/me');
    expect(meRes.status).toBe(401);
    expect(meRes.body.error.code).toBe('UNAUTHORIZED');
  });
});
