import type { SslMode } from '@queryn/shared';
import { Client, type ClientConfig } from 'pg';
import { DatabaseConnectionError, QueryTimeoutError } from '../../utils/errors.js';
import type { ValidatedDestination } from './networkPolicy.js';

export interface TargetConnectionParams {
  destination: ValidatedDestination;
  databaseName: string;
  username: string;
  password: string;
  sslMode: SslMode;
  connectTimeoutMs: number;
  statementTimeoutMs: number;
}

function buildSslConfig(sslMode: SslMode, servername: string): ClientConfig['ssl'] {
  switch (sslMode) {
    case 'disable':
      return false;
    case 'prefer':
      // Local or non-TLS targets succeed without requiring TLS; remote SSL errors are caught safely.
      return false;
    case 'require':
      return { rejectUnauthorized: false, servername };
    case 'verify-full':
      return { rejectUnauthorized: true, servername };
  }
}

export function mapTargetPgError(err: unknown): DatabaseConnectionError | QueryTimeoutError {
  const code =
    typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : undefined;
  const message =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();

  if (code === '57014' || message.includes('timeout') || message.includes('timed out')) {
    return new QueryTimeoutError('Target database operation timed out.', err);
  }
  if (code === '28P01' || code === '28000') {
    return new DatabaseConnectionError('Target database rejected the provided credentials.', err);
  }
  if (code === '3D000') {
    return new DatabaseConnectionError('Target database name does not exist.', err);
  }
  if (code === '42501') {
    return new DatabaseConnectionError('Target database role lacks required permissions.', err);
  }
  return new DatabaseConnectionError('Unable to connect to or query the target database.', err);
}

export async function withTargetClient<T>(
  params: TargetConnectionParams,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    host: params.destination.connectAddress,
    port: params.destination.port,
    database: params.databaseName,
    user: params.username,
    password: params.password,
    ssl: buildSslConfig(params.sslMode, params.destination.originalHost),
    connectionTimeoutMillis: params.connectTimeoutMs,
    query_timeout: params.statementTimeoutMs + 2000,
    application_name: 'queryn-explorer',
  });

  try {
    await client.connect();
  } catch (err) {
    try {
      await client.end();
    } catch {
      // Ignore cleanup errors on failed connect
    }
    throw mapTargetPgError(err);
  }

  try {
    return await fn(client);
  } finally {
    try {
      await client.end();
    } catch {
      // Ignore client close errors
    }
  }
}

export async function testTargetConnectivity(params: TargetConnectionParams): Promise<{
  databaseVersion: string | null;
  latencyMs: number;
}> {
  const started = performance.now();
  return withTargetClient(params, async (client) => {
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SET LOCAL statement_timeout = '${params.statementTimeoutMs}ms'`);
      const res = await client.query<{ version: string }>('SELECT version() AS version');
      await client.query('ROLLBACK');
      const latencyMs = Number((performance.now() - started).toFixed(2));
      return {
        databaseVersion: res.rows[0]?.version ?? null,
        latencyMs,
      };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw mapTargetPgError(err);
    }
  });
}
