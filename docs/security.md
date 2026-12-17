# Queryn Security Design

## 1. Threat Model & Trust Boundaries

1. **Client -> API:** Untrusted input. All payloads, params, and queries are validated with Zod. State-changing routes enforce CSRF + `APP_ORIGIN` verification.
2. **API -> Application DB:** Trusted internal store. Every query for `connections`, `analyses`, and `comparisons` scopes by `user_id` derived from the verified server-side session.
3. **API -> Target PostgreSQL:** High-risk boundary. Accepts user-supplied host/port/credentials and executes `EXPLAIN ANALYZE` on user-supplied SQL.

---

## 2. Authentication & Session Security

- **Password hashing:** Argon2id (`argon2` library) with strong memory/iteration parameters.
- **Session tokens:** 32-byte cryptographically random token (`crypto.randomBytes(32).toString('base64url')`). Only its SHA-256 hex digest (`token_hash`) is stored in `sessions`.
- **Cookies:** `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `COOKIE_SECURE=true` (required in production).
- **Session rotation:** Login and registration always issue a fresh session token; logout deletes the session record from PostgreSQL.
- **Rate limiting:** In-memory sliding-window/fixed-window rate limiting on `/auth/register`, `/auth/login`, `/connections/:id/test`, and `/analyses`.

---

## 3. Target Credential Encryption

- Algorithm: **AES-256-GCM** (`node:crypto`).
- Key management:
  - 32-byte key supplied via `CREDENTIAL_ENCRYPTION_KEY` (hex or base64), never stored in the database or source control.
  - Supports key versioning via `CREDENTIAL_KEY_VERSION` and optional `CREDENTIAL_ENCRYPTION_KEYS_PREVIOUS` mapping for key rotation.
- Payload structure: `v<version>:<12-byte-iv-base64>:<16-byte-auth-tag-base64>:<ciphertext-base64>`.
- Authenticated Additional Data (AAD): Binds ciphertext to `user_id` and `connection_id` so encrypted blobs cannot be transplanted across users or rows.
- Credentials are never returned by any `GET`/`POST`/`PATCH` endpoint and are scrubbed from error messages and structured logs.

---

## 4. Network & SSRF Controls

Because users specify database `host` and `port`, Queryn enforces destination validation both **when saving a connection** and **immediately before connecting (DNS resolution check against DNS rebinding)**:

1. Reject invalid hostnames, embedded credentials (`user@host`), path/query characters, and arbitrary connection string parameters.
2. Restrict ports to valid integers (`1..65535`) and enforce `ALLOWED_TARGET_PORTS` when configured.
3. Resolve DNS (`dns.lookup(..., { all: true })`) and inspect **every** returned IPv4/IPv6 address:
   - By default (`ALLOW_PRIVATE_TARGETS=false`), block:
     - Loopback (`127.0.0.0/8`, `::1`)
     - Link-local / Cloud Metadata (`169.254.0.0/16`, `fe80::/10`)
     - Private RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) & IPv6 ULA (`fc00::/7`)
     - Unspecified / Carrier-grade NAT / Multicast (`0.0.0.0/8`, `100.64.0.0/10`, `224.0.0.0/4`, `::`, `::ffff:*` mapped IPv4 checks)
   - If `ALLOWED_TARGET_HOSTS` is set, only explicitly allowlisted hostnames/IPs are permitted.
   - In self-hosted local development, `ALLOW_PRIVATE_TARGETS=true` may be configured intentionally so local/Docker PostgreSQL targets are reachable; cloud metadata ranges (`169.254.169.254` / `169.254.0.0/16`) remain blocked even when `ALLOW_PRIVATE_TARGETS=true` unless explicitly listed in `ALLOWED_TARGET_HOSTS`.
4. Connect directly to a validated resolved IP (or pass explicit `host`/`port` options to `pg`, never raw URI strings) with strict `connectionTimeoutMillis` so DNS rebinding between check and TCP connect cannot pivot to an internal IP.

---

## 5. SQL Validation & Execution Safety

`EXPLAIN ANALYZE` **executes** the query. Defense-in-depth is enforced in layers:

1. **Query length limit:** Reject queries exceeding `MAX_QUERY_LENGTH` (default 20,000 chars).
2. **PostgreSQL AST validation (`libpg-query`):**
   - Parse the SQL using PostgreSQL's real parser (`parseSync` / `parse`).
   - Require **exactly 1 statement** (`stmts.length === 1`). Reject empty input and multi-statement strings (`SELECT 1; DROP TABLE x;`).
   - Require root node to be `SelectStmt`.
   - Reject `SELECT ... INTO` (`intoClause` present), row-locking clauses (`lockingClause` such as `FOR UPDATE` / `FOR SHARE`), and `VALUES`-only or data-modifying CTEs (`WITH ... INSERT/UPDATE/DELETE/MERGE`). Recursively verify all `withClause.ctes[*].ctequery` and set operations (`larg`/`rarg`) are read-only `SelectStmt` nodes.
   - Reject DDL, DML, `COPY`, `CALL`, `DO`, `SET`, `BEGIN`, `COMMIT`, `PREPARE`, `EXECUTE`, `EXPLAIN`, `VACUUM`, `LISTEN`, etc.
3. **Database Execution Boundary:**
   - Dedicated `pg.Client` (or bounded short-lived connection) using structured config fields (`host`, `port`, `database`, `user`, `password`, `ssl`).
   - Immediately execute:
     ```sql
     BEGIN READ ONLY;
     SET LOCAL statement_timeout = '<QUERY_TIMEOUT_MS>ms';
     SET LOCAL lock_timeout = '1000ms';
     SET LOCAL idle_in_transaction_session_timeout = '<QUERY_TIMEOUT_MS + 2000>ms';
     ```
   - Execute `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) <validated_single_select>`.
   - Always execute `ROLLBACK` and close/release the client in `finally` regardless of success, error, or timeout.
4. **Concurrency Limiter:** Enforce `MAX_CONCURRENT_ANALYSES` to protect API and target resources.
5. **Restricted Target Role Guidance:** Users must connect with a dedicated read-only PostgreSQL role (no `SUPERUSER`, no `CREATE`, no untrusted `SECURITY DEFINER` function privileges, `NOSUPERUSER NOCREATEDB NOCREATEROLE`).

---

## 6. Redacted Logging & Error Hygiene

- Structured JSON logger redacts `password`, `passwordHash`, `token`, `tokenHash`, `cookie`, `authorization`, `x-csrf-token`, `encryptedCredentials`, `queryText`, and connection strings.
- Target database error details are mapped to safe, generic client messages without leaking host topology, credentials, or stack traces.
