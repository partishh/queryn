# Queryn — Interactive PostgreSQL Query Explorer

Queryn turns PostgreSQL `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` execution plans into normalized, evidence-based representations and diagnostics. PostgreSQL's plan output is the sole source of truth; every diagnostic signal traces directly to fields present in the captured plan.

---

## Architecture Overview

Queryn is organized as an npm workspaces monorepo:

- `apps/api` — Node.js + Express + TypeScript REST API (`/api/v1`), authentication, encrypted connection management, safe target query execution, and health endpoints.
- `packages/plan-engine` — Framework-independent PostgreSQL JSON plan parser, normalizer, metric calculator, and evidence-based diagnostic rule engine.
- `packages/shared` — Shared Zod schemas, TypeScript contracts, error codes, and constants.
- `database/migrations` — Versioned PostgreSQL schema migrations (`node-pg-migrate`).
- `docs/` — Architecture, API, security, and ADR documentation.

See [docs/architecture.md](docs/architecture.md), [docs/api.md](docs/api.md), and [docs/security.md](docs/security.md) for full details.

---

## Design Decisions

1. **Deployment model:** Self-hosted Docker (`docker-compose.yml`).
2. **PostgreSQL compatibility & network policy:** Built for PostgreSQL 15+ (verified locally on PostgreSQL 19.0). Local/private target hosts are blocked by default unless explicitly enabled via `ALLOW_PRIVATE_TARGETS` or `ALLOWED_TARGET_HOSTS` for controlled self-hosted environments.
3. **Credential storage:** Target database passwords encrypted at rest using AES-256-GCM with external key versioning (`CREDENTIAL_ENCRYPTION_KEY`, `CREDENTIAL_KEY_VERSION`).
4. **Package manager & migrations:** `npm` workspaces with `node-pg-migrate`.

---

## Prerequisites

- **Node.js:** v20+ (tested on Node v24.14.0)
- **npm:** v10+
- **PostgreSQL:** PostgreSQL 15+ (local PostgreSQL or Docker Compose)
- **Docker & Docker Compose:** Optional, for containerized local dependencies

---

## Local Development Setup

```bash
cp .env.example .env
# Edit .env with local-only development secrets and database URLs

# Option A: Start PostgreSQL via Docker Compose
docker compose up -d

# Install workspace dependencies
npm install

# Run database migrations
npm run db:migrate

# Start API development server (port 4000 by default)
npm run dev
```

### Quality & Test Commands

```bash
npm run build
npm run typecheck
npm run lint
npm run test
npm run test:integration
```

---

## Scope & Limitations

- PostgreSQL only (no MySQL, SQLite, or MongoDB).
- Read-only `SELECT` and `WITH ... SELECT` single-statement queries only (enforced via PostgreSQL AST parser and read-only transactions).
- No automatic SQL rewriting or guaranteed optimization claims.
- Web UI (`apps/web`) and plan comparison endpoints are planned next.
