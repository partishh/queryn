import type { NodeComputedMetrics, NormalizedPlanNode, PlanSummaryMetrics } from '../types.js';

export function computeNodeMetrics(node: {
  planRows?: number;
  actualRows?: number;
  actualTotalTime?: number;
  actualStartupTime?: number;
  actualLoops?: number;
  sharedHitBlocks?: number;
  sharedReadBlocks?: number;
}): NodeComputedMetrics {
  const hasActuals =
    node.actualRows !== undefined ||
    node.actualTotalTime !== undefined ||
    node.actualStartupTime !== undefined ||
    node.actualLoops !== undefined;

  let estimatedVsActualRowRatio: number | undefined;
  if (node.planRows !== undefined && node.actualRows !== undefined) {
    const est = Math.max(node.planRows, 1);
    const act = Math.max(node.actualRows, 1);
    estimatedVsActualRowRatio = Number((Math.max(est, act) / Math.min(est, act)).toFixed(2));
  }

  let totalSharedBlocks: number | undefined;
  let bufferHitRatio: number | undefined;
  if (node.sharedHitBlocks !== undefined || node.sharedReadBlocks !== undefined) {
    const hit = node.sharedHitBlocks ?? 0;
    const read = node.sharedReadBlocks ?? 0;
    totalSharedBlocks = hit + read;
    if (totalSharedBlocks > 0) {
      bufferHitRatio = Number((hit / totalSharedBlocks).toFixed(4));
    }
  }

  return {
    hasActuals,
    ...(estimatedVsActualRowRatio !== undefined ? { estimatedVsActualRowRatio } : {}),
    ...(totalSharedBlocks !== undefined ? { totalSharedBlocks } : {}),
    ...(bufferHitRatio !== undefined ? { bufferHitRatio } : {}),
  };
}

export function computePlanSummary(root: NormalizedPlanNode): PlanSummaryMetrics {
  const stack: NormalizedPlanNode[] = [root];
  let nodeCount = 0;
  let maxDepth = 0;
  let hasBuffers = false;
  let hasParallelWorkers = false;
  let totalSharedHitBlocks = 0;
  let totalSharedReadBlocks = 0;
  let totalTempWrittenBlocks = 0;

  while (stack.length > 0) {
    const node = stack.pop()!;
    nodeCount += 1;
    if (node.depth > maxDepth) {
      maxDepth = node.depth;
    }

    if (
      node.sharedHitBlocks !== undefined ||
      node.sharedReadBlocks !== undefined ||
      node.sharedDirtiedBlocks !== undefined ||
      node.sharedWrittenBlocks !== undefined
    ) {
      hasBuffers = true;
    }

    if (
      (node.workersPlanned !== undefined && node.workersPlanned > 0) ||
      (node.workersLaunched !== undefined && node.workersLaunched > 0) ||
      (node.workers !== undefined && node.workers.length > 0)
    ) {
      hasParallelWorkers = true;
    }

    totalSharedHitBlocks += node.sharedHitBlocks ?? 0;
    totalSharedReadBlocks += node.sharedReadBlocks ?? 0;
    totalTempWrittenBlocks += node.tempWrittenBlocks ?? 0;

    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]!);
    }
  }

  return {
    nodeCount,
    maxDepth,
    hasBuffers,
    hasParallelWorkers,
    totalSharedHitBlocks,
    totalSharedReadBlocks,
    totalTempWrittenBlocks,
  };
}
