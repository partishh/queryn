import {
  analyzeExecutionPlan,
  PlanParseError,
  type NormalizedExecutionPlan,
  type RawPostgreSqlPlanEnvelope,
} from '@queryn/plan-engine';
import type { CreateAnalysisRequest, ListAnalysesQuery } from '@queryn/shared';
import type { Pool } from 'pg';
import { InvalidPlanError, NotFoundError } from '../../utils/errors.js';
import type { ConnectionsService } from '../connections/connections.service.js';
import { runTargetExplain } from './analysisRunner.js';
import { ConcurrencyLimiter } from './concurrencyLimiter.js';
import { validateReadOnlySql } from './sqlValidator.js';

interface AnalysisRow {
  id: string;
  user_id: string;
  connection_id: string | null;
  connection_label: string | null;
  query_text: string;
  planning_time_ms: string | number | null;
  execution_time_ms: string | number | null;
  plan_json: RawPostgreSqlPlanEnvelope;
  normalized_plan: NormalizedExecutionPlan;
  schema_version: number;
  database_version: string | null;
  created_at: Date;
}

export interface AnalysisSummaryDto {
  id: string;
  connectionId: string | null;
  connectionLabel: string | null;
  queryText: string;
  planningTimeMs: number | null;
  executionTimeMs: number | null;
  databaseVersion: string | null;
  nodeCount: number;
  diagnosticCount: number;
  createdAt: string;
}

export interface AnalysisDetailDto extends AnalysisSummaryDto {
  schemaVersion: number;
  rawPlan: RawPostgreSqlPlanEnvelope;
  normalizedPlan: NormalizedExecutionPlan;
}

function toNullableNumber(val: string | number | null): number | null {
  if (val === null || val === undefined) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function toSummaryDto(row: AnalysisRow): AnalysisSummaryDto {
  return {
    id: row.id,
    connectionId: row.connection_id,
    connectionLabel: row.connection_label,
    queryText: row.query_text,
    planningTimeMs: toNullableNumber(row.planning_time_ms),
    executionTimeMs: toNullableNumber(row.execution_time_ms),
    databaseVersion: row.database_version,
    nodeCount: row.normalized_plan?.summary?.nodeCount ?? 0,
    diagnosticCount: row.normalized_plan?.diagnostics?.length ?? 0,
    createdAt: row.created_at.toISOString(),
  };
}

function toDetailDto(row: AnalysisRow): AnalysisDetailDto {
  return {
    ...toSummaryDto(row),
    schemaVersion: row.schema_version,
    rawPlan: row.plan_json,
    normalizedPlan: row.normalized_plan,
  };
}

export class AnalysesService {
  private readonly limiter: ConcurrencyLimiter;

  constructor(
    private readonly pool: Pool,
    private readonly connectionsService: ConnectionsService,
    private readonly options: {
      maxQueryLength: number;
      queryTimeoutMs: number;
      connectTimeoutMs: number;
      maxConcurrentAnalyses: number;
    },
  ) {
    this.limiter = new ConcurrencyLimiter(options.maxConcurrentAnalyses);
  }

  async createAnalysis(userId: string, input: CreateAnalysisRequest): Promise<AnalysisDetailDto> {
    const validatedSql = await validateReadOnlySql(input.query, this.options.maxQueryLength);
    const target = await this.connectionsService.resolveTargetForExecution(
      userId,
      input.connectionId,
    );

    const { rawPlanOutput, databaseVersion } = await this.limiter.run(() =>
      runTargetExplain({
        destination: target.destination,
        databaseName: target.connection.databaseName,
        username: target.connection.username,
        password: target.password,
        sslMode: target.connection.sslMode,
        connectTimeoutMs: this.options.connectTimeoutMs,
        queryTimeoutMs: this.options.queryTimeoutMs,
        validatedSql,
        includeBuffers: input.includeBuffers,
      }),
    );

    let analyzed: ReturnType<typeof analyzeExecutionPlan>;
    try {
      analyzed = analyzeExecutionPlan(rawPlanOutput);
    } catch (err) {
      if (err instanceof PlanParseError) {
        throw new InvalidPlanError(err.message);
      }
      throw err;
    }

    const res = await this.pool.query<AnalysisRow>(
      `INSERT INTO analyses (
         user_id, connection_id, connection_label, query_text,
         planning_time_ms, execution_time_ms, plan_json, normalized_plan,
         schema_version, database_version
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)
       RETURNING *`,
      [
        userId,
        target.connection.id,
        target.connection.name,
        validatedSql,
        analyzed.normalizedPlan.planningTimeMs,
        analyzed.normalizedPlan.executionTimeMs,
        JSON.stringify(analyzed.rawPlan),
        JSON.stringify(analyzed.normalizedPlan),
        analyzed.normalizedPlan.schemaVersion,
        databaseVersion,
      ],
    );

    return toDetailDto(res.rows[0]!);
  }

  async list(
    userId: string,
    query: ListAnalysesQuery,
  ): Promise<{ analyses: AnalysisSummaryDto[]; total: number }> {
    const params: unknown[] = [userId];
    let whereClause = 'WHERE user_id = $1';
    if (query.connectionId) {
      params.push(query.connectionId);
      whereClause += ` AND connection_id = $${params.length}`;
    }

    const countRes = await this.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM analyses ${whereClause}`,
      params,
    );

    const listParams = [...params, query.limit, query.offset];
    const rowsRes = await this.pool.query<AnalysisRow>(
      `SELECT * FROM analyses
       ${whereClause}
       ORDER BY created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams,
    );

    return {
      analyses: rowsRes.rows.map(toSummaryDto),
      total: Number(countRes.rows[0]?.total ?? 0),
    };
  }

  async getById(userId: string, analysisId: string): Promise<AnalysisDetailDto> {
    const res = await this.pool.query<AnalysisRow>(
      `SELECT * FROM analyses
       WHERE id = $1 AND user_id = $2
       LIMIT 1`,
      [analysisId, userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new NotFoundError('Analysis not found.');
    }
    return toDetailDto(row);
  }

  async delete(userId: string, analysisId: string): Promise<void> {
    const res = await this.pool.query(
      'DELETE FROM analyses WHERE id = $1 AND user_id = $2',
      [analysisId, userId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundError('Analysis not found.');
    }
  }
}
