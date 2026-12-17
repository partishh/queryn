import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import { redactString, redactValue } from '../../src/utils/logger.js';

function validEnvOverrides(): Record<string, string> {
  return {
    NODE_ENV: 'test',
    PORT: '4000',
    APP_DATABASE_URL: 'postgresql://postgres:secret@localhost:5432/queryn_test_app',
    SESSION_SECRET: randomBytes(32).toString('hex'),
    CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CREDENTIAL_KEY_VERSION: '1',
    APP_ORIGIN: 'http://localhost:5173',
    COOKIE_SECURE: 'false',
    LOG_LEVEL: 'silent',
  };
}

describe('parseEnv', () => {
  it('parses valid environment configuration with hex encryption key', () => {
    const cfg = parseEnv(validEnvOverrides());
    expect(cfg.PORT).toBe(4000);
    expect(cfg.CREDENTIAL_ENCRYPTION_KEY).toHaveLength(32);
    expect(cfg.ALLOW_PRIVATE_TARGETS).toBe(false);
  });

  it('parses base64 32-byte encryption key and previous key versions', () => {
    const base64Key = randomBytes(32).toString('base64');
    const prevHex = randomBytes(32).toString('hex');
    const cfg = parseEnv({
      ...validEnvOverrides(),
      CREDENTIAL_ENCRYPTION_KEY: base64Key,
      CREDENTIAL_KEY_VERSION: '2',
      CREDENTIAL_ENCRYPTION_KEYS_PREVIOUS: JSON.stringify({ '1': prevHex }),
      ALLOWED_TARGET_HOSTS: 'db.internal, 10.0.0.5',
      ALLOWED_TARGET_PORTS: '5432, 5433',
    });

    expect(cfg.CREDENTIAL_ENCRYPTION_KEY).toHaveLength(32);
    expect(cfg.CREDENTIAL_ENCRYPTION_KEYS_PREVIOUS.get(1)).toHaveLength(32);
    expect(cfg.ALLOWED_TARGET_HOSTS).toEqual(['db.internal', '10.0.0.5']);
    expect(cfg.ALLOWED_TARGET_PORTS).toEqual([5432, 5433]);
  });

  it('rejects short SESSION_SECRET and malformed encryption keys', () => {
    expect(() =>
      parseEnv({
        ...validEnvOverrides(),
        SESSION_SECRET: 'too-short',
      }),
    ).toThrow(/SESSION_SECRET/);

    expect(() =>
      parseEnv({
        ...validEnvOverrides(),
        CREDENTIAL_ENCRYPTION_KEY: 'not-32-bytes',
      }),
    ).toThrow(/CREDENTIAL_ENCRYPTION_KEY/);
  });
});

describe('logger redaction', () => {
  it('redacts sensitive fields and PostgreSQL connection strings', () => {
    const masked = redactString('failed connecting to postgresql://alice:supersecret@db.host:5432/prod');
    expect(masked).not.toContain('supersecret');
    expect(masked).toContain('postgresql://[REDACTED]');

    const obj = redactValue({
      userId: '123',
      password: 'my-secret-password',
      queryText: 'SELECT * FROM secrets WHERE token = 1',
      nested: {
        tokenHash: 'abc123',
        safeField: 'ok',
      },
    }) as Record<string, unknown>;

    expect(obj.userId).toBe('123');
    expect(obj.password).toBe('[REDACTED]');
    expect(obj.queryText).toBe('[REDACTED]');
    expect((obj.nested as Record<string, unknown>).tokenHash).toBe('[REDACTED]');
    expect((obj.nested as Record<string, unknown>).safeField).toBe('ok');
  });
});
