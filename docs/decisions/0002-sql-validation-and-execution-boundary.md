# ADR 0002: SQL Validation & Safe Execution Boundary

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` executes the submitted SQL statement on the target PostgreSQL database. String prefix checks (e.g., `startsWith("SELECT")`) are trivially bypassed with comments, CTEs (`WITH d AS (DELETE FROM ...) SELECT * FROM d`), or stacked statements.

## Decision

1. Parse submitted SQL with `libpg-query` (PostgreSQL's actual C parser compiled for Node.js).
2. Allow only a single `SelectStmt`, recursively validating `withClause.ctes` and set-operation branches (`larg`/`rarg`) so no `InsertStmt`, `UpdateStmt`, `DeleteStmt`, `MergeStmt`, `intoClause`, or `lockingClause` (`FOR UPDATE`) is permitted.
3. Wrap execution in `BEGIN READ ONLY` with `SET LOCAL statement_timeout`, `SET LOCAL lock_timeout`, and guaranteed `ROLLBACK` + connection teardown in `finally`.
4. Reject client-supplied `EXPLAIN` prefixes; Queryn constructs the `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` wrapper itself.

## Known Parser Limitations

- Read-only `SELECT` calls to volatile or side-effecting PostgreSQL functions cannot be fully prevented by AST inspection alone; therefore, users must still provide a restricted PostgreSQL role, and `BEGIN READ ONLY` prevents persistent writes inside standard transactions.
