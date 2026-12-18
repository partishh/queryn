import type { SslMode } from '@queryn/shared';
import type { ValidatedDestination } from '../connections/networkPolicy.js';
import { mapTargetPgError, withTargetClient } from '../connections/targetClient.js';
import { InvalidPlanError, TargetQueryError } from '../../utils/errors.js';

export interface RunExplainParams {
  destination: ValidatedDestination;
  databaseName: string;
  username: string;
  password: string;
  sslMode: SslMode;
  connectTimeoutMs: number;
  queryTimeoutMs: number;
  validatedSql: string;
  includeBuffers: boolean;
}

export interface RunExplainResult {
  rawPlanOutput: unknown;
  databaseVersion: string | null;
}

export async function runTargetExplain(params: RunExplainParams): Promise<RunExplainResult> {
  const explainOptions = params.includeBuffers
    ? 'ANALYZE, BUFFERS, FORMAT JSON'
    : 'ANALYZE, FORMAT JSON';

  return withTargetClient(
    {
      destination: params.destination,
      databaseName: params.databaseName,
      username: params.username,
      password: params.password,
      sslMode: params.sslMode,
      connectTimeoutMs: params.connectTimeoutMs,
      statementTimeoutMs: params.queryTimeoutMs,
    },
    async (client) => {
      try {
        await client.query('BEGIN READ ONLY');
        await client.query(`SET LOCAL statement_timeout = '${params.queryTimeoutMs}ms'`);
        await client.query("SET LOCAL lock_timeout = '1000ms'");
        await client.query(
          `SET LOCAL idle_in_transaction_session_timeout = '${params.queryTimeoutMs + 2000}ms'`,
        );

        const versionRes = await client.query<{ version: string }>('SELECT version() AS version');
        const databaseVersion = versionRes.rows[0]?.version ?? null;

        const explainRes = await client.query<Record<string, unknown>>(
          `EXPLAIN (${explainOptions}) ${params.validatedSql}`,
        );

        const firstRow = explainRes.rows[0];
        const rawPlanOutput = firstRow ? firstRow['QUERY PLAN'] : undefined;
        if (rawPlanOutput === undefined) {
          throw new InvalidPlanError('Target database did not return a QUERY PLAN payload.');
        }

        return {
          rawPlanOutput,
          databaseVersion,
        };
      } catch (err) {
        if (err instanceof InvalidPlanError) {
          throw err;
        }
        const pgCode =
          typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : undefined;
        // Syntax/undefined table/column/permission errors during EXPLAIN are mapped cleanly
        if (pgCode === '57014') {
          throw mapTargetPgError(err);
        }
        if (pgCode && (pgCode.startsWith('42') || pgCode.startsWith('22') || pgCode === '25006')) {
          throw new TargetQueryError(
            'Target database rejected the query during analysis (syntax, missing object, or permission restriction).',
            err,
          );
        }
        throw mapTargetPgError(err);
      } finally {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure on aborted/closed transactions
        }
      }
    },
  );
}
