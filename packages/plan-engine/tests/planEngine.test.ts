import { describe, expect, it } from 'vitest';
import {
  analyzeExecutionPlan,
  NORMALIZED_PLAN_SCHEMA_VERSION,
  PlanParseError,
} from '../src/index.js';

describe('@queryn/plan-engine', () => {
  it('parses a standard EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) plan and preserves unknown fields', () => {
    const raw = [
      {
        Plan: {
          'Node Type': 'Index Scan',
          'Scan Direction': 'Forward',
          'Index Name': 'users_pkey',
          'Relation Name': 'users',
          Schema: 'public',
          Alias: 'users',
          'Startup Cost': 0.29,
          'Total Cost': 8.3,
          'Plan Rows': 1,
          'Plan Width': 64,
          'Actual Startup Time': 0.04,
          'Actual Total Time': 0.05,
          'Actual Rows': 1,
          'Actual Loops': 1,
          'Index Cond': '(id = 10)',
          'Shared Hit Blocks': 3,
          'Shared Read Blocks': 1,
          'Future Custom Field': 'keep-me',
        },
        'Planning Time': 0.18,
        'Execution Time': 1.24,
        Settings: { work_mem: '4MB' },
      },
    ];

    const result = analyzeExecutionPlan(raw);
    expect(result.normalizedPlan.schemaVersion).toBe(NORMALIZED_PLAN_SCHEMA_VERSION);
    expect(result.normalizedPlan.hasAnalyzeMetrics).toBe(true);
    expect(result.normalizedPlan.planningTimeMs).toBe(0.18);
    expect(result.normalizedPlan.executionTimeMs).toBe(1.24);
    expect(result.normalizedPlan.metadata['Settings']).toEqual({ work_mem: '4MB' });

    const root = result.normalizedPlan.root;
    expect(root.id).toBe('n0');
    expect(root.nodeType).toBe('Index Scan');
    expect(root.indexName).toBe('users_pkey');
    expect(root.relationName).toBe('users');
    expect(root.metrics.bufferHitRatio).toBe(0.75);
    expect(root.properties['Index Cond']).toBe('(id = 10)');
    expect(root.properties['Future Custom Field']).toBe('keep-me');
  });

  it('handles plans without ANALYZE metrics (estimates only)', () => {
    const raw = {
      Plan: {
        'Node Type': 'Seq Scan',
        'Relation Name': 'events',
        'Startup Cost': 0,
        'Total Cost': 150,
        'Plan Rows': 5000,
        'Plan Width': 32,
      },
    };

    const result = analyzeExecutionPlan(raw);
    expect(result.normalizedPlan.hasAnalyzeMetrics).toBe(false);
    expect(result.normalizedPlan.root.actualRows).toBeUndefined();
    expect(result.normalizedPlan.root.metrics.hasActuals).toBe(false);
    expect(result.normalizedPlan.planningTimeMs).toBeNull();
    expect(result.normalizedPlan.executionTimeMs).toBeNull();
  });

  it('normalizes complex multi-child joins, bitmap scans, CTEs, subplans, and parallel workers', () => {
    const raw = [
      {
        Plan: {
          'Node Type': 'Gather',
          'Workers Planned': 2,
          'Workers Launched': 2,
          'Actual Rows': 50,
          'Actual Loops': 1,
          Plans: [
            {
              'Node Type': 'Hash Join',
              'Parent Relationship': 'Outer',
              'Join Type': 'Inner',
              'Hash Cond': '(o.user_id = u.id)',
              'Actual Rows': 25,
              'Actual Loops': 3,
              Workers: [{ 'Worker Number': 0, 'Actual Rows': 10 }],
              Plans: [
                {
                  'Node Type': 'Bitmap Heap Scan',
                  'Parent Relationship': 'Outer',
                  'Relation Name': 'orders',
                  'Actual Rows': 200,
                  'Actual Loops': 3,
                  Plans: [
                    {
                      'Node Type': 'Bitmap Index Scan',
                      'Parent Relationship': 'Outer',
                      'Index Name': 'idx_orders_status',
                      'Actual Rows': 200,
                      'Actual Loops': 3,
                    },
                  ],
                },
                {
                  'Node Type': 'Hash',
                  'Parent Relationship': 'Inner',
                  'Hash Batches': 2,
                  'Temp Written Blocks': 40,
                  'Actual Rows': 100,
                  'Actual Loops': 3,
                  Plans: [
                    {
                      'Node Type': 'CTE Scan',
                      'Parent Relationship': 'Outer',
                      'Subplan Name': 'InitPlan 1 (returns $0)',
                      'Actual Rows': 100,
                      'Actual Loops': 3,
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ];

    const result = analyzeExecutionPlan(raw);
    expect(result.normalizedPlan.summary.nodeCount).toBe(6);
    expect(result.normalizedPlan.summary.hasParallelWorkers).toBe(true);
    expect(result.normalizedPlan.summary.totalTempWrittenBlocks).toBe(40);
    const hashNode = result.normalizedPlan.root.children[0]?.children[1];
    expect(hashNode?.nodeType).toBe('Hash');
    expect(hashNode?.children[0]?.subplanName).toBe('InitPlan 1 (returns $0)');
    expect(
      result.normalizedPlan.diagnostics.some((d) => d.ruleId === 'TEMP_SPILL_DETECTED'),
    ).toBe(true);
  });

  it('triggers evidence-based diagnostics for row mismatch, seq scan, filter discard, loops, and reads', () => {
    const raw = [
      {
        Plan: {
          'Node Type': 'Nested Loop',
          'Plan Rows': 10,
          'Actual Rows': 5000,
          'Actual Loops': 1,
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Relation Name': 'big_logs',
              'Plan Rows': 100,
              'Actual Rows': 15000,
              'Actual Loops': 1,
              'Rows Removed by Filter': 90000,
              'Shared Hit Blocks': 200,
              'Shared Read Blocks': 2500,
            },
            {
              'Node Type': 'Index Only Scan',
              'Relation Name': 'accounts',
              'Index Name': 'accounts_pkey',
              'Plan Rows': 1,
              'Actual Rows': 1,
              'Actual Loops': 1500,
            },
          ],
        },
      },
    ];

    const result = analyzeExecutionPlan(raw);
    const ruleIds = new Set(result.normalizedPlan.diagnostics.map((d) => d.ruleId));

    expect(ruleIds.has('ROW_ESTIMATE_MISMATCH')).toBe(true);
    expect(ruleIds.has('LARGE_SEQ_SCAN')).toBe(true);
    expect(ruleIds.has('HIGH_FILTER_DISCARD')).toBe(true);
    expect(ruleIds.has('HIGH_LOOP_COUNT')).toBe(true);
    expect(ruleIds.has('HIGH_SHARED_BUFFER_READS')).toBe(true);
  });

  it('supports unknown future node types without failing', () => {
    const raw = {
      Plan: {
        'Node Type': 'Vectorized Quantum Scan',
        'Plan Rows': 10,
        'Custom Engine Metric': 42,
      },
    };
    const result = analyzeExecutionPlan(raw);
    expect(result.normalizedPlan.root.nodeType).toBe('Vectorized Quantum Scan');
    expect(result.normalizedPlan.root.properties['Custom Engine Metric']).toBe(42);
  });

  it('handles deeply nested trees iteratively without stack overflow and enforces max node limit', () => {
    let deepPlan: Record<string, unknown> = { 'Node Type': 'Result', 'Plan Rows': 1 };
    for (let i = 0; i < 1200; i += 1) {
      deepPlan = {
        'Node Type': 'Subquery Scan',
        'Plan Rows': 1,
        Plans: [deepPlan],
      };
    }

    const result = analyzeExecutionPlan({ Plan: deepPlan });
    expect(result.normalizedPlan.summary.nodeCount).toBe(1201);
    expect(result.normalizedPlan.summary.maxDepth).toBe(1200);

    expect(() => analyzeExecutionPlan({ Plan: deepPlan }, { maxNodes: 500 })).toThrow(
      PlanParseError,
    );
  });

  it('rejects empty, malformed JSON, and structurally invalid plans', () => {
    expect(() => analyzeExecutionPlan('')).toThrow(PlanParseError);
    expect(() => analyzeExecutionPlan('{not json')).toThrow(PlanParseError);
    expect(() => analyzeExecutionPlan([])).toThrow(PlanParseError);
    expect(() => analyzeExecutionPlan({})).toThrow(PlanParseError);
    expect(() => analyzeExecutionPlan({ Plan: {} })).toThrow(PlanParseError);
    expect(() => analyzeExecutionPlan({ Plan: { 'Node Type': 'Result', Plans: 'bad' } })).toThrow(
      PlanParseError,
    );
  });
});
