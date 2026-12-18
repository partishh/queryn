import { computeNodeMetrics, computePlanSummary } from '../metrics/computeMetrics.js';
import type {
  NormalizedPlanNode,
  PlanSummaryMetrics,
  RawPostgreSqlPlanEnvelope,
} from '../types.js';

const KNOWN_NODE_FIELDS = new Set([
  'Node Type',
  'Parent Relationship',
  'Relation Name',
  'Schema',
  'Alias',
  'Index Name',
  'Join Type',
  'Strategy',
  'Startup Cost',
  'Total Cost',
  'Plan Rows',
  'Plan Width',
  'Actual Startup Time',
  'Actual Total Time',
  'Actual Rows',
  'Actual Loops',
  'Shared Hit Blocks',
  'Shared Read Blocks',
  'Shared Dirtied Blocks',
  'Shared Written Blocks',
  'Local Hit Blocks',
  'Local Read Blocks',
  'Temp Read Blocks',
  'Temp Written Blocks',
  'Rows Removed by Filter',
  'Rows Removed by Index Recheck',
  'Rows Removed by Join Filter',
  'Workers Planned',
  'Workers Launched',
  'Subplan Name',
  'Workers',
  'Plans',
]);

function optString(raw: Record<string, unknown>, key: string): string | undefined {
  const v = raw[key];
  return typeof v === 'string' ? v : undefined;
}

function optNumber(raw: Record<string, unknown>, key: string): number | undefined {
  const v = raw[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function extractExtraProperties(raw: Record<string, unknown>): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!KNOWN_NODE_FIELDS.has(key)) {
      properties[key] = value;
    }
  }
  return properties;
}

function buildNormalizedNode(
  raw: Record<string, unknown>,
  id: string,
  parentId: string | null,
  depth: number,
): NormalizedPlanNode {
  const startupCost = optNumber(raw, 'Startup Cost');
  const totalCost = optNumber(raw, 'Total Cost');
  const planRows = optNumber(raw, 'Plan Rows');
  const planWidth = optNumber(raw, 'Plan Width');
  const actualStartupTime = optNumber(raw, 'Actual Startup Time');
  const actualTotalTime = optNumber(raw, 'Actual Total Time');
  const actualRows = optNumber(raw, 'Actual Rows');
  const actualLoops = optNumber(raw, 'Actual Loops');
  const sharedHitBlocks = optNumber(raw, 'Shared Hit Blocks');
  const sharedReadBlocks = optNumber(raw, 'Shared Read Blocks');
  const sharedDirtiedBlocks = optNumber(raw, 'Shared Dirtied Blocks');
  const sharedWrittenBlocks = optNumber(raw, 'Shared Written Blocks');
  const localHitBlocks = optNumber(raw, 'Local Hit Blocks');
  const localReadBlocks = optNumber(raw, 'Local Read Blocks');
  const tempReadBlocks = optNumber(raw, 'Temp Read Blocks');
  const tempWrittenBlocks = optNumber(raw, 'Temp Written Blocks');
  const rowsRemovedByFilter = optNumber(raw, 'Rows Removed by Filter');
  const rowsRemovedByIndexRecheck = optNumber(raw, 'Rows Removed by Index Recheck');
  const rowsRemovedByJoinFilter = optNumber(raw, 'Rows Removed by Join Filter');
  const workersPlanned = optNumber(raw, 'Workers Planned');
  const workersLaunched = optNumber(raw, 'Workers Launched');

  const rawWorkers = raw['Workers'];
  const workers = Array.isArray(rawWorkers)
    ? rawWorkers.filter(
        (w): w is Record<string, unknown> =>
          typeof w === 'object' && w !== null && !Array.isArray(w),
      )
    : undefined;

  const parentRelationship = optString(raw, 'Parent Relationship');
  const relationName = optString(raw, 'Relation Name');
  const schema = optString(raw, 'Schema');
  const alias = optString(raw, 'Alias');
  const indexName = optString(raw, 'Index Name');
  const joinType = optString(raw, 'Join Type');
  const strategy = optString(raw, 'Strategy');
  const subplanName = optString(raw, 'Subplan Name');

  return {
    id,
    parentId,
    depth,
    nodeType: String(raw['Node Type']),
    ...(parentRelationship !== undefined ? { parentRelationship } : {}),
    ...(relationName !== undefined ? { relationName } : {}),
    ...(schema !== undefined ? { schema } : {}),
    ...(alias !== undefined ? { alias } : {}),
    ...(indexName !== undefined ? { indexName } : {}),
    ...(joinType !== undefined ? { joinType } : {}),
    ...(strategy !== undefined ? { strategy } : {}),
    ...(startupCost !== undefined ? { startupCost } : {}),
    ...(totalCost !== undefined ? { totalCost } : {}),
    ...(planRows !== undefined ? { planRows } : {}),
    ...(planWidth !== undefined ? { planWidth } : {}),
    ...(actualStartupTime !== undefined ? { actualStartupTime } : {}),
    ...(actualTotalTime !== undefined ? { actualTotalTime } : {}),
    ...(actualRows !== undefined ? { actualRows } : {}),
    ...(actualLoops !== undefined ? { actualLoops } : {}),
    ...(sharedHitBlocks !== undefined ? { sharedHitBlocks } : {}),
    ...(sharedReadBlocks !== undefined ? { sharedReadBlocks } : {}),
    ...(sharedDirtiedBlocks !== undefined ? { sharedDirtiedBlocks } : {}),
    ...(sharedWrittenBlocks !== undefined ? { sharedWrittenBlocks } : {}),
    ...(localHitBlocks !== undefined ? { localHitBlocks } : {}),
    ...(localReadBlocks !== undefined ? { localReadBlocks } : {}),
    ...(tempReadBlocks !== undefined ? { tempReadBlocks } : {}),
    ...(tempWrittenBlocks !== undefined ? { tempWrittenBlocks } : {}),
    ...(rowsRemovedByFilter !== undefined ? { rowsRemovedByFilter } : {}),
    ...(rowsRemovedByIndexRecheck !== undefined ? { rowsRemovedByIndexRecheck } : {}),
    ...(rowsRemovedByJoinFilter !== undefined ? { rowsRemovedByJoinFilter } : {}),
    ...(workersPlanned !== undefined ? { workersPlanned } : {}),
    ...(workersLaunched !== undefined ? { workersLaunched } : {}),
    ...(subplanName !== undefined ? { subplanName } : {}),
    ...(workers !== undefined ? { workers } : {}),
    metrics: computeNodeMetrics({
      planRows,
      actualRows,
      actualTotalTime,
      actualStartupTime,
      actualLoops,
      sharedHitBlocks,
      sharedReadBlocks,
    }),
    properties: extractExtraProperties(raw),
    children: [],
  };
}

export function normalizePlanTree(envelope: RawPostgreSqlPlanEnvelope): {
  root: NormalizedPlanNode;
  summary: PlanSummaryMetrics;
  hasAnalyzeMetrics: boolean;
  planningTimeMs: number | null;
  executionTimeMs: number | null;
  metadata: Record<string, unknown>;
} {
  const root = buildNormalizedNode(envelope.Plan, 'n0', null, 0);

  interface StackFrame {
    raw: Record<string, unknown>;
    normalized: NormalizedPlanNode;
  }

  const stack: StackFrame[] = [{ raw: envelope.Plan, normalized: root }];
  let hasAnalyzeMetrics = root.metrics.hasActuals;

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const rawChildren = frame.raw['Plans'];
    if (!Array.isArray(rawChildren) || rawChildren.length === 0) {
      continue;
    }

    const childNodes: NormalizedPlanNode[] = [];
    for (let i = 0; i < rawChildren.length; i += 1) {
      const rawChild = rawChildren[i] as Record<string, unknown>;
      const childId = `${frame.normalized.id}.${i}`;
      const childNorm = buildNormalizedNode(
        rawChild,
        childId,
        frame.normalized.id,
        frame.normalized.depth + 1,
      );
      if (childNorm.metrics.hasActuals) {
        hasAnalyzeMetrics = true;
      }
      childNodes.push(childNorm);
    }

    frame.normalized.children = childNodes;
    for (let i = childNodes.length - 1; i >= 0; i -= 1) {
      stack.push({
        raw: rawChildren[i] as Record<string, unknown>,
        normalized: childNodes[i]!,
      });
    }
  }

  const metadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(envelope)) {
    if (key !== 'Plan' && key !== 'Planning Time' && key !== 'Execution Time') {
      metadata[key] = value;
    }
  }

  const summary = computePlanSummary(root);

  return {
    root,
    summary,
    hasAnalyzeMetrics,
    planningTimeMs:
      typeof envelope['Planning Time'] === 'number' ? envelope['Planning Time'] : null,
    executionTimeMs:
      typeof envelope['Execution Time'] === 'number' ? envelope['Execution Time'] : null,
    metadata,
  };
}
