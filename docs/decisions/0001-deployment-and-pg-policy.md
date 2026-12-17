# ADR 0001: Deployment Model & PostgreSQL Compatibility Policy

- **Status:** Accepted
- **Date:** 2026-12-17

## Decision

1. **Initial Deployment Target:** Self-hosted Docker (`docker-compose.yml`) is the primary initial deployment model.
2. **Network Policy:** Outbound SSRF/private-IP blocking is enabled by default (`ALLOW_PRIVATE_TARGETS=false`), with explicit opt-in (`ALLOW_PRIVATE_TARGETS=true` or `ALLOWED_TARGET_HOSTS`) for self-hosted local/Docker PostgreSQL targets. Link-local metadata addresses (`169.254.0.0/16`) remain blocked unless explicitly allowlisted.
3. **PostgreSQL Compatibility:** Target compatibility is designed for PostgreSQL 15–18 and verified on this host against PostgreSQL 19.0. Only PostgreSQL versions covered by automated integration tests in a given environment may be advertised as verified.
4. **Migrations & Tooling:** `npm` workspaces with `node-pg-migrate` SQL migrations in `database/migrations/`.
