import type { DiagnosticSignal, NormalizedPlanNode } from '../types.js';

function collectNodesPreOrder(root: NormalizedPlanNode): NormalizedPlanNode[] {
  const nodes: NormalizedPlanNode[] = [];
  const stack: NormalizedPlanNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    nodes.push(node);
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]!);
    }
  }
  return nodes;
}

export function evaluateDiagnostics(root: NormalizedPlanNode): DiagnosticSignal[] {
  const signals: DiagnosticSignal[] = [];
  const nodes = collectNodesPreOrder(root);

  for (const node of nodes) {
    // 1. Large row estimate vs actual discrepancy
    if (
      node.planRows !== undefined &&
      node.actualRows !== undefined &&
      node.metrics.estimatedVsActualRowRatio !== undefined &&
      node.metrics.estimatedVsActualRowRatio >= 10 &&
      Math.abs(node.actualRows - node.planRows) >= 100
    ) {
      const direction = node.actualRows > node.planRows ? 'underestimated' : 'overestimated';
      signals.push({
        ruleId: 'ROW_ESTIMATE_MISMATCH',
        severity: node.metrics.estimatedVsActualRowRatio >= 100 ? 'critical' : 'warning',
        title: `Planner ${direction} rows on ${node.nodeType}`,
        explanation: `Estimated ${node.planRows} rows vs actual ${node.actualRows} rows (${node.metrics.estimatedVsActualRowRatio}x difference).`,
        caveat:
          'Large cardinality errors often point to stale table statistics (ANALYZE), skewed distributions, or correlated multi-column predicates.',
        nodeIds: [node.id],
        evidence: {
          nodeType: node.nodeType,
          relationName: node.relationName,
          planRows: node.planRows,
          actualRows: node.actualRows,
          ratio: node.metrics.estimatedVsActualRowRatio,
        },
      });
    }

    // 2. Large sequential scan
    if (node.nodeType === 'Seq Scan') {
      const observedRows = node.actualRows ?? node.planRows ?? 0;
      const discarded = node.rowsRemovedByFilter ?? 0;
      if (observedRows >= 10_000 || discarded >= 10_000) {
        signals.push({
          ruleId: 'LARGE_SEQ_SCAN',
          severity: 'info',
          title: `Sequential scan processed a high row count${node.relationName ? ` on ${node.relationName}` : ''}`,
          explanation: `Seq Scan emitted ${observedRows} rows${discarded > 0 ? ` and filtered out ${discarded} rows` : ''}.`,
          caveat:
            'A sequential scan is not automatically bad; it can be faster than an index scan when reading a large portion of a table or when the table is small.',
          nodeIds: [node.id],
          evidence: {
            relationName: node.relationName,
            actualRows: node.actualRows,
            planRows: node.planRows,
            rowsRemovedByFilter: node.rowsRemovedByFilter,
          },
        });
      }
    }

    // 3. High rows removed by filter / join filter / index recheck
    const removedCount =
      (node.rowsRemovedByFilter ?? 0) +
      (node.rowsRemovedByIndexRecheck ?? 0) +
      (node.rowsRemovedByJoinFilter ?? 0);
    if (
      removedCount >= 1000 &&
      node.actualRows !== undefined &&
      removedCount >= Math.max(node.actualRows, 1) * 5
    ) {
      signals.push({
        ruleId: 'HIGH_FILTER_DISCARD',
        severity: 'warning',
        title: `Many rows discarded after scan/join on ${node.nodeType}`,
        explanation: `${removedCount} rows were discarded by filters while returning ${node.actualRows} rows.`,
        caveat:
          'High discard counts can indicate a missing or non-selective index predicate, though selective filters on small tables may not benefit from indexing.',
        nodeIds: [node.id],
        evidence: {
          nodeType: node.nodeType,
          relationName: node.relationName,
          actualRows: node.actualRows,
          rowsRemovedByFilter: node.rowsRemovedByFilter,
          rowsRemovedByIndexRecheck: node.rowsRemovedByIndexRecheck,
          rowsRemovedByJoinFilter: node.rowsRemovedByJoinFilter,
        },
      });
    }

    // 4. High loop count
    if (node.actualLoops !== undefined && node.actualLoops >= 100) {
      signals.push({
        ruleId: 'HIGH_LOOP_COUNT',
        severity: node.actualLoops >= 1000 ? 'warning' : 'info',
        title: `Node executed ${node.actualLoops} loops (${node.nodeType})`,
        explanation: `${node.nodeType} executed ${node.actualLoops} times, multiplying per-loop work across iterations.`,
        caveat:
          'High loop counts are typical on the inner side of Nested Loop joins; verify whether per-loop time is tiny (fast index lookup) or whether a Hash/Merge join would reduce work.',
        nodeIds: [node.id],
        evidence: {
          nodeType: node.nodeType,
          relationName: node.relationName,
          actualLoops: node.actualLoops,
          actualTotalTime: node.actualTotalTime,
        },
      });
    }

    // 5. High shared buffer reads (disk/OS cache reads)
    if (node.sharedReadBlocks !== undefined && node.sharedReadBlocks >= 1000) {
      signals.push({
        ruleId: 'HIGH_SHARED_BUFFER_READS',
        severity: 'warning',
        title: `High shared block reads on ${node.nodeType}`,
        explanation: `Node read ${node.sharedReadBlocks} blocks outside PostgreSQL shared buffers${node.sharedHitBlocks !== undefined ? ` (${node.sharedHitBlocks} buffer hits)` : ''}.`,
        caveat:
          'Buffer reads depend heavily on cache warmth at capture time; repeated runs may show different hit/read ratios.',
        nodeIds: [node.id],
        evidence: {
          nodeType: node.nodeType,
          sharedReadBlocks: node.sharedReadBlocks,
          sharedHitBlocks: node.sharedHitBlocks,
          bufferHitRatio: node.metrics.bufferHitRatio,
        },
      });
    }

    // 6. Temp disk spill (Temp Written Blocks or external Sort/Hash)
    const sortSpaceType =
      typeof node.properties['Sort Space Type'] === 'string'
        ? node.properties['Sort Space Type']
        : undefined;
    const hashBatches =
      typeof node.properties['Hash Batches'] === 'number'
        ? node.properties['Hash Batches']
        : undefined;

    if (
      (node.tempWrittenBlocks !== undefined && node.tempWrittenBlocks > 0) ||
      sortSpaceType === 'Disk' ||
      (hashBatches !== undefined && hashBatches > 1)
    ) {
      signals.push({
        ruleId: 'TEMP_SPILL_DETECTED',
        severity: 'warning',
        title: `Temporary disk spill in ${node.nodeType}`,
        explanation: `Operation spilled intermediate data to temporary disk storage.`,
        caveat:
          'Disk spills occur when sort or hash state exceeds work_mem; consider reducing input row volume or evaluating work_mem sizing carefully.',
        nodeIds: [node.id],
        evidence: {
          nodeType: node.nodeType,
          tempWrittenBlocks: node.tempWrittenBlocks,
          tempReadBlocks: node.tempReadBlocks,
          sortSpaceType,
          hashBatches,
        },
      });
    }
  }

  return signals;
}
