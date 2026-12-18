import { describe, expect, it } from 'vitest';
import { ConcurrencyLimiter } from '../../src/modules/analyses/concurrencyLimiter.js';
import { validateReadOnlySql } from '../../src/modules/analyses/sqlValidator.js';
import { ConcurrencyLimitError, UnsupportedSqlError } from '../../src/utils/errors.js';

describe('validateReadOnlySql', () => {
  it('accepts single read-only SELECT, WITH, and UNION queries and strips trailing semicolons', async () => {
    const simple = await validateReadOnlySql('SELECT id, email FROM users WHERE id = 1;', 1000);
    expect(simple).toBe('SELECT id, email FROM users WHERE id = 1');

    const withCte = await validateReadOnlySql(
      '/* comment */ WITH active AS (SELECT id FROM users) SELECT * FROM active;',
      1000,
    );
    expect(withCte).toContain('WITH active AS');

    const unionQuery = await validateReadOnlySql('SELECT 1 UNION ALL SELECT 2', 1000);
    expect(unionQuery).toBe('SELECT 1 UNION ALL SELECT 2');
  });

  it('rejects empty, oversized, malformed, and multi-statement SQL', async () => {
    await expect(validateReadOnlySql('   ', 1000)).rejects.toThrow(UnsupportedSqlError);
    await expect(validateReadOnlySql('SELECT 1', 5)).rejects.toThrow(UnsupportedSqlError);
    await expect(validateReadOnlySql('SELEC FORM', 1000)).rejects.toThrow(UnsupportedSqlError);
    await expect(validateReadOnlySql('SELECT 1; SELECT 2;', 1000)).rejects.toThrow(
      UnsupportedSqlError,
    );
    await expect(validateReadOnlySql('SELECT 1; DROP TABLE users;', 1000)).rejects.toThrow(
      UnsupportedSqlError,
    );
  });

  it('rejects DML, DDL, transaction control, utility commands, data-modifying CTEs, SELECT INTO, and FOR UPDATE', async () => {
    const blockedQueries = [
      'INSERT INTO users (email) VALUES (\'a@b.com\')',
      'UPDATE users SET email = \'x\'',
      'DELETE FROM users',
      'CREATE TABLE evil (id int)',
      'DROP TABLE users',
      'ALTER TABLE users ADD COLUMN x int',
      'TRUNCATE TABLE users',
      'BEGIN',
      'COMMIT',
      'SET statement_timeout = 0',
      'DO $$ BEGIN PERFORM 1; END $$',
      'CALL my_proc()',
      'COPY users TO STDOUT',
      'EXPLAIN SELECT 1',
      'WITH deleted AS (DELETE FROM users RETURNING id) SELECT * FROM deleted',
      'WITH ins AS (INSERT INTO logs VALUES (1) RETURNING id) SELECT * FROM ins',
      'SELECT * INTO new_users FROM users',
      'SELECT * FROM users FOR UPDATE',
      'SELECT * FROM users FOR SHARE',
    ];

    for (const sql of blockedQueries) {
      await expect(validateReadOnlySql(sql, 5000)).rejects.toThrow(UnsupportedSqlError);
    }
  });
});

describe('ConcurrencyLimiter', () => {
  it('enforces max concurrent executions and releases slots on failure', async () => {
    const limiter = new ConcurrencyLimiter(1);

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const firstTask = limiter.run(async () => {
      await firstGate;
      return 'done';
    });

    await expect(limiter.run(async () => 'second')).rejects.toThrow(ConcurrencyLimitError);
    releaseFirst();
    await expect(firstTask).resolves.toBe('done');
    expect(limiter.activeCount).toBe(0);

    await expect(
      limiter.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(limiter.activeCount).toBe(0);
  });
});
