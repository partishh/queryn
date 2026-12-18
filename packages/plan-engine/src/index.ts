import { evaluateDiagnostics } from './analyzer/diagnostics.js';
import { computeNodeMetrics, computePlanSummary } from './metrics/computeMetrics.js';
import { normalizePlanTree } from './normalizer/normalizePlan.js';
import { DEFAULT_MAX_PLAN_NODES, parseRawPlanEnvelope, PlanParseError } from './parser/parsePlan.js';
import {
  NORMALIZED_PLAN_SCHEMA_VERSION,
  type AnalyzePlanResult,
  type DiagnosticSeverity,
  type DiagnosticSignal,
  type NodeComputedMetrics,
  type NormalizedExecutionPlan,
  type NormalizedPlanNode,
  type PlanSummaryMetrics,
  type RawPostgreSqlPlanEnvelope,
} from './types.js';

export {
  DEFAULT_MAX_PLAN_NODES,
  NORMALIZED_PLAN_SCHEMA_VERSION,
  PlanParseError,
  computeNodeMetrics,
  computePlanSummary,
  evaluateDiagnostics,
  normalizePlanTree,
  parseRawPlanEnvelope,
};

export type {
  AnalyzePlanResult,
  DiagnosticSeverity,
  DiagnosticSignal,
  NodeComputedMetrics,
  NormalizedExecutionPlan,
  NormalizedPlanNode,
  PlanSummaryMetrics,
  RawPostgreSqlPlanEnvelope,
};

export function analyzeExecutionPlan(
  rawInput: unknown,
  options: { maxNodes?: number } = {},
): AnalyzePlanResult {
  const rawPlan = parseRawPlanEnvelope(rawInput, options);
  const normalized = normalizePlanTree(rawPlan);
  const diagnostics = evaluateDiagnostics(normalized.root);

  return {
    rawPlan,
    normalizedPlan: {
      schemaVersion: NORMALIZED_PLAN_SCHEMA_VERSION,
      hasAnalyzeMetrics: normalized.hasAnalyzeMetrics,
      planningTimeMs: normalized.planningTimeMs,
      executionTimeMs: normalized.executionTimeMs,
      root: normalized.root,
      summary: normalized.summary,
      diagnostics,
      metadata: normalized.metadata,
    },
  };
}
