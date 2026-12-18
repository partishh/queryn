export const NORMALIZED_PLAN_SCHEMA_VERSION = 1;

export type DiagnosticSeverity = 'info' | 'warning' | 'critical';

export interface DiagnosticSignal {
  ruleId: string;
  severity: DiagnosticSeverity;
  title: string;
  explanation: string;
  caveat: string;
  nodeIds: string[];
  evidence: Record<string, unknown>;
}

export interface NodeComputedMetrics {
  hasActuals: boolean;
  estimatedVsActualRowRatio?: number;
  totalSharedBlocks?: number;
  bufferHitRatio?: number;
}

export interface NormalizedPlanNode {
  id: string;
  parentId: string | null;
  depth: number;
  nodeType: string;
  parentRelationship?: string;
  relationName?: string;
  schema?: string;
  alias?: string;
  indexName?: string;
  joinType?: string;
  strategy?: string;
  startupCost?: number;
  totalCost?: number;
  planRows?: number;
  planWidth?: number;
  actualStartupTime?: number;
  actualTotalTime?: number;
  actualRows?: number;
  actualLoops?: number;
  sharedHitBlocks?: number;
  sharedReadBlocks?: number;
  sharedDirtiedBlocks?: number;
  sharedWrittenBlocks?: number;
  localHitBlocks?: number;
  localReadBlocks?: number;
  tempReadBlocks?: number;
  tempWrittenBlocks?: number;
  rowsRemovedByFilter?: number;
  rowsRemovedByIndexRecheck?: number;
  rowsRemovedByJoinFilter?: number;
  workersPlanned?: number;
  workersLaunched?: number;
  subplanName?: string;
  workers?: Array<Record<string, unknown>>;
  metrics: NodeComputedMetrics;
  properties: Record<string, unknown>;
  children: NormalizedPlanNode[];
}

export interface PlanSummaryMetrics {
  nodeCount: number;
  maxDepth: number;
  hasBuffers: boolean;
  hasParallelWorkers: boolean;
  totalSharedHitBlocks: number;
  totalSharedReadBlocks: number;
  totalTempWrittenBlocks: number;
}

export interface NormalizedExecutionPlan {
  schemaVersion: typeof NORMALIZED_PLAN_SCHEMA_VERSION;
  hasAnalyzeMetrics: boolean;
  planningTimeMs: number | null;
  executionTimeMs: number | null;
  root: NormalizedPlanNode;
  summary: PlanSummaryMetrics;
  diagnostics: DiagnosticSignal[];
  metadata: Record<string, unknown>;
}

export interface RawPostgreSqlPlanEnvelope {
  Plan: Record<string, unknown>;
  'Planning Time'?: number;
  'Execution Time'?: number;
  [key: string]: unknown;
}

export interface AnalyzePlanResult {
  rawPlan: RawPostgreSqlPlanEnvelope;
  normalizedPlan: NormalizedExecutionPlan;
}
