# Queryn Architecture

## System Overview

```text
Client (REST / Future React Web App)
  │
  │ HTTPS / JSON API (/api/v1) + HTTP-only Session Cookie + CSRF Header
  ▼
Express API (apps/api)
  ├── Request ID, Structured Redacted Logger, Rate Limiter, Error Middleware
  ├── Auth & Session Middleware (Argon2id + SHA-256 hashed opaque session tokens)
  ├── Connections Module (AES-256-GCM credential vault + SSRF/DNS validator)
  └── Analyses Module
        ├── SQL AST Validator (libpg-query: single SELECT / WITH SELECT only)
        ├── Concurrency Limiter (semaphore per process / config)
        ├── Target Execution Runner (pg Pool/Client, READ ONLY tx, timeouts, ROLLBACK)
        └── Plan Engine (packages/plan-engine)
              ├── Raw JSON Validator
              ├── Node Normalizer (preserves raw JSON + extensible properties)
              ├── Metric Calculator (safe semantics only)
              └── Evidence-Based Diagnostic Rules
  │
  ▼
Application PostgreSQL
  ├── users
  ├── sessions
  ├── connections
  ├── analyses
  └── comparisons
```

## Package & Module Boundaries

| Workspace | Responsibility | Forbidden Dependencies |
| :--- | :--- | :--- |
| `packages/shared` | Shared Zod schemas, API envelope types, error codes, constants | `express`, `pg`, `react` |
| `packages/plan-engine` | PostgreSQL JSON plan parsing, normalization, safe metrics, diagnostics | `express`, `pg`, `react`, filesystem/network I/O |
| `apps/api` | HTTP routing, auth/sessions, SSRF policy, encryption, PG execution, persistence | React / browser DOM |

## Data Model & Retention Semantics

### Tables

1. **`users`**
   - `id UUID PRIMARY KEY`
   - `email VARCHAR(320) UNIQUE NOT NULL` (normalized lowercase + trimmed)
   - `password_hash TEXT NOT NULL` (Argon2id)
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`

2. **`sessions`**
   - `id UUID PRIMARY KEY`
   - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
   - `token_hash TEXT UNIQUE NOT NULL` (SHA-256 of opaque high-entropy token)
   - `expires_at TIMESTAMPTZ NOT NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`

3. **`connections`**
   - `id UUID PRIMARY KEY`
   - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
   - `name VARCHAR(120) NOT NULL`
   - `host TEXT NOT NULL`
   - `port INTEGER NOT NULL`
   - `database_name TEXT NOT NULL`
   - `username TEXT NOT NULL`
   - `ssl_mode VARCHAR(32) NOT NULL DEFAULT 'prefer'` (`disable`, `prefer`, `require`, `verify-full`)
   - `encrypted_credentials TEXT NOT NULL` (serialized AES-256-GCM payload: `v<ver>:<iv_b64>:<tag_b64>:<ciphertext_b64>`)
   - `encryption_key_version INTEGER NOT NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `last_tested_at TIMESTAMPTZ` (nullable)

4. **`analyses`**
   - `id UUID PRIMARY KEY`
   - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
   - `connection_id UUID REFERENCES connections(id) ON DELETE SET NULL`
   - `connection_label VARCHAR(120)` (snapshot of connection name at capture time so history stays meaningful if connection is deleted)
   - `query_text TEXT NOT NULL`
   - `planning_time_ms NUMERIC` (nullable)
   - `execution_time_ms NUMERIC` (nullable)
   - `plan_json JSONB NOT NULL` (raw PostgreSQL JSON plan)
   - `normalized_plan JSONB NOT NULL` (versioned normalized tree + diagnostics)
   - `schema_version INTEGER NOT NULL DEFAULT 1`
   - `database_version TEXT` (nullable)
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`

5. **`comparisons`**
   - `id UUID PRIMARY KEY`
   - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
   - `baseline_analysis_id UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE`
   - `compared_analysis_id UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `CHECK (baseline_analysis_id <> compared_analysis_id)`

### Deletion & Retention Semantics

- Deleting a **user** cascades to all owned `sessions`, `connections`, `analyses`, and `comparisons`.
- Deleting a **connection** sets `analyses.connection_id = NULL` (`ON DELETE SET NULL`) so historical analyses are preserved, with `connection_label` retained for context.
- Deleting an **analysis** cascades to any `comparisons` referencing it.

### Required Indexes

- Unique index on `users(email)`
- Index on `sessions(token_hash)` and `sessions(expires_at)`
- Index on `connections(user_id)`
- Index on `analyses(user_id, created_at DESC)` and `analyses(connection_id)`
- Index on `comparisons(user_id, created_at DESC)` and unique `(user_id, baseline_analysis_id, compared_analysis_id)`
