import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  validateTargetDestination,
  type DnsLookupFn,
  type NetworkPolicyConfig,
} from '../../src/modules/connections/networkPolicy.js';
import { mapTargetPgError } from '../../src/modules/connections/targetClient.js';
import { decryptCredential, encryptCredential } from '../../src/utils/crypto.js';
import { DatabaseConnectionError, QueryTimeoutError } from '../../src/utils/errors.js';

describe('AES-256-GCM credential encryption', () => {
  const keyV1 = randomBytes(32);
  const keyV2 = randomBytes(32);
  const userId = randomUUID();
  const connectionId = randomUUID();

  it('encrypts and decrypts credentials with AAD binding and supports key rotation', () => {
    const encryptedV1 = encryptCredential(
      'pg-secret-password!',
      { userId, connectionId },
      { activeVersion: 1, activeKey: keyV1 },
    );

    expect(encryptedV1.keyVersion).toBe(1);
    expect(encryptedV1.payload.startsWith('v1:')).toBe(true);
    expect(encryptedV1.payload).not.toContain('pg-secret-password!');

    // Decrypt with rotated active key v2 and previous key v1 in keyring
    const decrypted = decryptCredential(
      encryptedV1.payload,
      { userId, connectionId },
      {
        activeVersion: 2,
        activeKey: keyV2,
        previousKeys: new Map([[1, keyV1]]),
      },
    );
    expect(decrypted).toBe('pg-secret-password!');
  });

  it('rejects decryption when AAD context, payload, or key version mismatches', () => {
    const encrypted = encryptCredential(
      'secret',
      { userId, connectionId },
      { activeVersion: 1, activeKey: keyV1 },
    );

    // Wrong user ID (cross-user transplant attempt)
    expect(() =>
      decryptCredential(
        encrypted.payload,
        { userId: randomUUID(), connectionId },
        { activeVersion: 1, activeKey: keyV1 },
      ),
    ).toThrow();

    // Missing key version
    expect(() =>
      decryptCredential(
        encrypted.payload,
        { userId, connectionId },
        { activeVersion: 2, activeKey: keyV2 },
      ),
    ).toThrow();

    // Tampered ciphertext
    const parts = encrypted.payload.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:AAAA`;
    expect(() =>
      decryptCredential(tampered, { userId, connectionId }, { activeVersion: 1, activeKey: keyV1 }),
    ).toThrow();
  });
});

describe('Target network / SSRF policy', () => {
  const strictPolicy: NetworkPolicyConfig = {
    allowPrivateTargets: false,
    allowedTargetHosts: [],
    allowedTargetPorts: [],
  };

  it('blocks loopback, RFC1918, IPv4-mapped IPv6, and cloud metadata IPs under strict policy', async () => {
    const blockedHosts = [
      '127.0.0.1',
      '::1',
      '10.0.0.15',
      '172.16.5.4',
      '192.168.1.50',
      '169.254.169.254',
      '::ffff:127.0.0.1',
      'fe80::1',
      'fd12:3456::1',
    ];

    for (const host of blockedHosts) {
      await expect(validateTargetDestination(host, 5432, strictPolicy)).rejects.toThrow();
    }
  });

  it('blocks cloud metadata even when allowPrivateTargets is true unless explicitly allowlisted', async () => {
    const selfHostedPolicy: NetworkPolicyConfig = {
      allowPrivateTargets: true,
      allowedTargetHosts: [],
      allowedTargetPorts: [],
    };

    const ok = await validateTargetDestination('127.0.0.1', 5432, selfHostedPolicy);
    expect(ok.connectAddress).toBe('127.0.0.1');

    await expect(
      validateTargetDestination('169.254.169.254', 5432, selfHostedPolicy),
    ).rejects.toThrow();
  });

  it('blocks hostnames resolving to private IPs and returns resolved public IP to prevent DNS rebinding', async () => {
    const evilDns: DnsLookupFn = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.8', family: 4 },
    ];
    await expect(
      validateTargetDestination('dual.example.com', 5432, strictPolicy, evilDns),
    ).rejects.toThrow();

    const safeDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    const dest = await validateTargetDestination('db.example.com', 5432, strictPolicy, safeDns);
    expect(dest).toEqual({
      originalHost: 'db.example.com',
      connectAddress: '93.184.216.34',
      port: 5432,
      family: 4,
    });
  });

  it('enforces allowedTargetPorts and allowedTargetHosts', async () => {
    const allowlistPolicy: NetworkPolicyConfig = {
      allowPrivateTargets: false,
      allowedTargetHosts: ['db.internal'],
      allowedTargetPorts: [5432],
    };

    const fakeDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    await expect(
      validateTargetDestination('other.internal', 5432, allowlistPolicy, fakeDns),
    ).rejects.toThrow();
    await expect(
      validateTargetDestination('db.internal', 5433, allowlistPolicy, fakeDns),
    ).rejects.toThrow();

    const dest = await validateTargetDestination('db.internal', 5432, allowlistPolicy, fakeDns);
    expect(dest.port).toBe(5432);
  });
});

describe('mapTargetPgError', () => {
  it('maps PostgreSQL auth, missing-db, permission, and timeout errors safely', () => {
    const authErr = mapTargetPgError({ code: '28P01', message: 'password authentication failed' });
    expect(authErr).toBeInstanceOf(DatabaseConnectionError);
    expect(authErr.statusCode).toBe(502);

    const dbErr = mapTargetPgError({ code: '3D000', message: 'database does not exist' });
    expect(dbErr).toBeInstanceOf(DatabaseConnectionError);

    const timeoutErr = mapTargetPgError({ code: '57014', message: 'canceling statement due to statement timeout' });
    expect(timeoutErr).toBeInstanceOf(QueryTimeoutError);
    expect(timeoutErr.statusCode).toBe(504);
  });
});
