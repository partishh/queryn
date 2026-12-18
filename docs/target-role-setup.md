# Restricted Target PostgreSQL Role Setup

Queryn executes `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` against your target database inside a `READ ONLY` transaction. Because `EXPLAIN ANALYZE` runs the query and PostgreSQL read-only transactions do not automatically block expensive functions or sensitive catalog access, always connect using a dedicated restricted role.

## Recommended Setup

```sql
-- 1. Create a non-privileged login role
CREATE ROLE queryn_explorer WITH
  LOGIN
  PASSWORD 'REPLACE_WITH_STRONG_PASSWORD'
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOREPLICATION
  NOINHERIT;

-- 2. Restrict connection limits and default statement timeout at the role level
ALTER ROLE queryn_explorer CONNECTION LIMIT 5;
ALTER ROLE queryn_explorer SET statement_timeout = '5000ms';
ALTER ROLE queryn_explorer SET default_transaction_read_only = on;

-- 3. Grant read-only access only to the target database and schemas/tables you want to analyze
GRANT CONNECT ON DATABASE your_app_db TO queryn_explorer;
GRANT USAGE ON SCHEMA public TO queryn_explorer;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO queryn_explorer;

-- Optional: revoke public function execution or schema creation if restricted
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```

## Notes

- Never connect Queryn with a `postgres` superuser or migration role.
- When running self-hosted Docker, ensure the target PostgreSQL instance is reachable from the Queryn API container/host and configure `ALLOW_PRIVATE_TARGETS` / `ALLOWED_TARGET_HOSTS` intentionally.
