import type { RawPostgreSqlPlanEnvelope } from '../types.js';

export class PlanParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanParseError';
  }
}

export const DEFAULT_MAX_PLAN_NODES = 5000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asOptionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Validates raw PostgreSQL `EXPLAIN (FORMAT JSON)` output (either a 1-element
 * array wrapper or the unwrapped envelope object) without discarding fields.
 */
export function parseRawPlanEnvelope(
  input: unknown,
  options: { maxNodes?: number } = {},
): RawPostgreSqlPlanEnvelope {
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_PLAN_NODES;
  let parsed: unknown = input;

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new PlanParseError('Execution plan JSON is empty.');
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new PlanParseError('Execution plan is not valid JSON.');
    }
  }

  let envelope: unknown = parsed;
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      throw new PlanParseError('Execution plan array is empty.');
    }
    envelope = parsed[0];
  }

  if (!isPlainObject(envelope)) {
    throw new PlanParseError('Execution plan envelope must be a JSON object.');
  }

  const rootPlan = envelope['Plan'];
  if (!isPlainObject(rootPlan)) {
    throw new PlanParseError('Execution plan envelope is missing a valid "Plan" object.');
  }

  // Iteratively validate tree nodes and enforce node-count guardrails.
  const stack: Record<string, unknown>[] = [rootPlan];
  let nodeCount = 0;

  while (stack.length > 0) {
    const current = stack.pop()!;
    nodeCount += 1;
    if (nodeCount > maxNodes) {
      throw new PlanParseError(
        `Execution plan exceeds the maximum supported node limit (${maxNodes}).`,
      );
    }

    const nodeType = current['Node Type'];
    if (typeof nodeType !== 'string' || nodeType.trim().length === 0) {
      throw new PlanParseError('Plan node is missing a valid string "Node Type".');
    }

    const children = current['Plans'];
    if (children !== undefined) {
      if (!Array.isArray(children)) {
        throw new PlanParseError('Plan node "Plans" field must be an array when present.');
      }
      for (let i = children.length - 1; i >= 0; i -= 1) {
        const child = children[i];
        if (!isPlainObject(child)) {
          throw new PlanParseError('Child plan node must be a JSON object.');
        }
        stack.push(child);
      }
    }
  }

  const planningTime = asOptionalFiniteNumber(envelope['Planning Time']);
  const executionTime = asOptionalFiniteNumber(envelope['Execution Time']);

  return {
    ...envelope,
    Plan: rootPlan,
    ...(planningTime !== undefined ? { 'Planning Time': planningTime } : {}),
    ...(executionTime !== undefined ? { 'Execution Time': executionTime } : {}),
  };
}
