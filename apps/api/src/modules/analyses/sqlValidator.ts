import { parse } from 'libpg-query';
import { UnsupportedSqlError } from '../../utils/errors.js';

const FORBIDDEN_AST_KEYS = new Set([
  'InsertStmt',
  'UpdateStmt',
  'DeleteStmt',
  'MergeStmt',
  'CopyStmt',
  'CallStmt',
  'DoStmt',
  'TransactionStmt',
  'VariableSetStmt',
  'ExplainStmt',
  'CreateStmt',
  'DropStmt',
  'AlterTableStmt',
  'TruncateStmt',
  'GrantStmt',
  'LockStmt',
  'VacuumStmt',
  'PrepareStmt',
  'ExecuteStmt',
  'DeallocateStmt',
  'ListenStmt',
  'NotifyStmt',
  'lockingClause',
  'intoClause',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNoForbiddenNodes(root: unknown): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      for (const item of current) {
        stack.push(item);
      }
      continue;
    }
    if (!isPlainObject(current)) continue;

    for (const [key, value] of Object.entries(current)) {
      if (FORBIDDEN_AST_KEYS.has(key)) {
        if (key === 'intoClause') {
          throw new UnsupportedSqlError('SELECT ... INTO statements are not permitted.');
        }
        if (key === 'lockingClause') {
          throw new UnsupportedSqlError(
            'Row-locking clauses (FOR UPDATE / FOR SHARE) are not permitted.',
          );
        }
        throw new UnsupportedSqlError(
          `Unsupported SQL construct (${key}). Only read-only SELECT and WITH queries are allowed.`,
        );
      }
      if (value !== null && typeof value === 'object') {
        stack.push(value);
      }
    }
  }
}

function validateSelectStmt(selectNode: unknown): void {
  if (!isPlainObject(selectNode)) {
    throw new UnsupportedSqlError('Only read-only SELECT and WITH queries are supported.');
  }

  if (selectNode['intoClause'] !== undefined) {
    throw new UnsupportedSqlError('SELECT ... INTO statements are not permitted.');
  }

  if (Array.isArray(selectNode['lockingClause']) && selectNode['lockingClause'].length > 0) {
    throw new UnsupportedSqlError(
      'Row-locking clauses (FOR UPDATE / FOR SHARE) are not permitted.',
    );
  }

  const withClause = selectNode['withClause'];
  if (isPlainObject(withClause) && Array.isArray(withClause['ctes'])) {
    for (const cteWrapper of withClause['ctes']) {
      if (!isPlainObject(cteWrapper) || !isPlainObject(cteWrapper['CommonTableExpr'])) {
        throw new UnsupportedSqlError('Invalid CTE structure.');
      }
      const cte = cteWrapper['CommonTableExpr'];
      const cteQuery = cte['ctequery'];
      if (!isPlainObject(cteQuery) || !('SelectStmt' in cteQuery)) {
        throw new UnsupportedSqlError(
          'Data-modifying CTEs (WITH ... INSERT/UPDATE/DELETE) are not permitted.',
        );
      }
      validateSelectStmt(cteQuery['SelectStmt']);
    }
  }

  if (selectNode['larg'] !== undefined) {
    validateSelectStmt(selectNode['larg']);
  }
  if (selectNode['rarg'] !== undefined) {
    validateSelectStmt(selectNode['rarg']);
  }

  assertNoForbiddenNodes(selectNode);
}

/**
 * Validates that user-supplied SQL is a single read-only SELECT / WITH query
 * using PostgreSQL's own parser (`libpg-query`), and extracts the single
 * statement without trailing semicolons.
 */
export async function validateReadOnlySql(
  rawSql: string,
  maxLength: number,
): Promise<string> {
  const trimmed = rawSql.trim();
  if (!trimmed) {
    throw new UnsupportedSqlError('SQL query cannot be empty.');
  }
  if (trimmed.length > maxLength) {
    throw new UnsupportedSqlError(
      `SQL query exceeds maximum allowed length of ${maxLength} characters.`,
    );
  }

  let parsed: Awaited<ReturnType<typeof parse>>;
  try {
    parsed = await parse(trimmed);
  } catch {
    throw new UnsupportedSqlError('SQL query contains syntax errors or unsupported PostgreSQL syntax.');
  }

  if (!Array.isArray(parsed.stmts) || parsed.stmts.length === 0) {
    throw new UnsupportedSqlError('SQL query contains no executable statement.');
  }
  if (parsed.stmts.length > 1) {
    throw new UnsupportedSqlError('Multiple SQL statements are not permitted.');
  }

  const rawStmt = parsed.stmts[0] as {
    stmt?: Record<string, unknown>;
    stmt_location?: number;
    stmt_len?: number;
  };

  if (!rawStmt?.stmt || !isPlainObject(rawStmt.stmt)) {
    throw new UnsupportedSqlError('Unable to inspect SQL statement AST.');
  }

  const stmtKeys = Object.keys(rawStmt.stmt);
  if (stmtKeys.length !== 1 || stmtKeys[0] !== 'SelectStmt') {
    throw new UnsupportedSqlError(
      'Only single read-only SELECT and WITH queries are supported.',
    );
  }

  validateSelectStmt(rawStmt.stmt['SelectStmt']);

  // Slice to the exact statement bounds when provided so trailing `;` / comments
  // cannot interfere with `EXPLAIN (...) <stmt>`.
  let normalizedSql = trimmed;
  if (typeof rawStmt.stmt_len === 'number' && rawStmt.stmt_len > 0) {
    const start = typeof rawStmt.stmt_location === 'number' ? rawStmt.stmt_location : 0;
    const sliced = Buffer.from(trimmed, 'utf8')
      .subarray(start, start + rawStmt.stmt_len)
      .toString('utf8')
      .trim();
    if (sliced.length > 0) {
      normalizedSql = sliced;
    }
  }

  normalizedSql = normalizedSql.replace(/;+\s*$/, '').trim();
  if (!normalizedSql) {
    throw new UnsupportedSqlError('SQL query cannot be empty.');
  }

  return normalizedSql;
}
