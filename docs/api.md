# Queryn API Contract (`/api/v1`)

All API routes under `/api/v1` accept and return `application/json`. Every response carries an `X-Request-Id` header and mirrors `requestId` in error payloads.

## Envelope Format

### Success
```json
{
  "success": true,
  "data": {}
}
```

### Error
```json
{
  "success": false,
  "error": {
    "code": "DATABASE_CONNECTION_FAILED",
    "message": "Unable to connect to the target database.",
    "requestId": "550e8400-e29b-41d4-a716-446655440000"
  }
}
```

## Authentication & CSRF

- Sessions are stored server-side and issued via an `HttpOnly`, `SameSite=Lax` (configurable) cookie named `queryn_session`.
- State-changing authenticated endpoints (`POST`, `PATCH`, `PUT`, `DELETE`) require CSRF protection:
  - Clients must include a custom `X-CSRF-Token` header matching the `queryn_csrf` cookie (double-submit token issued on login/register/session fetch) and pass origin checks against `APP_ORIGIN`.
- Never expose session tokens, password hashes, or encrypted credentials in API responses.

---

## Health Endpoints (Unauthenticated, Redacted)

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Process liveness (`200 OK` when Express is serving) |
| `GET` | `/ready` | Readiness check verifying application PostgreSQL connectivity (`200 OK` or `503 Service Unavailable`) |

---

## Auth Endpoints (`/api/v1/auth`)

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/auth/register` | Public (rate-limited) | Create user account, rotate/create session, set cookies |
| `POST` | `/api/v1/auth/login` | Public (rate-limited) | Verify Argon2id password, create new session, set cookies |
| `POST` | `/api/v1/auth/logout` | Authenticated + CSRF | Revoke current session and clear cookies |
| `GET` | `/api/v1/auth/me` | Authenticated | Return current user (`id`, `email`, `createdAt`) and refresh CSRF cookie if needed |

---

## Connection Endpoints (`/api/v1/connections`)

All endpoints require authentication and enforce `user_id` ownership. Returning `404` for non-existent or non-owned IDs prevents resource enumeration.

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/v1/connections` | List user's saved connections (never returns passwords) |
| `POST` | `/api/v1/connections` | Validate host/port/SSRF policy, encrypt password, store connection |
| `GET` | `/api/v1/connections/:id` | Get connection metadata by ID (no password) |
| `PATCH` | `/api/v1/connections/:id` | Update connection metadata and/or rotate password |
| `DELETE` | `/api/v1/connections/:id` | Delete connection (preserves historical analyses) |
| `POST` | `/api/v1/connections/:id/test` | Decrypt credentials, validate resolved DNS/IP, test target PG handshake (`SELECT 1`, read-only/version check), update `last_tested_at` |

---

## Analysis Endpoints (`/api/v1/analyses`)

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `POST` | `/api/v1/analyses` | Validate single read-only SQL query, execute `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` inside a rolled-back read-only transaction, normalize plan & diagnostics, persist & return result |
| `GET` | `/api/v1/analyses` | List owned analyses (paginated, newest first) |
| `GET` | `/api/v1/analyses/:id` | Get full analysis details (query, metrics, normalized plan, diagnostics, raw plan) |
| `DELETE` | `/api/v1/analyses/:id` | Delete owned analysis |

*(Plan comparison endpoints are planned for a subsequent release.)*

---

## HTTP Status Codes

- `200` / `201` — Success
- `400` — Malformed JSON or schema validation failure (`VALIDATION_ERROR`)
- `401` — Missing, expired, or invalid session (`UNAUTHORIZED`)
- `403` — Authenticated but CSRF/origin check failed (`FORBIDDEN`)
- `404` — Resource does not exist or is not owned by the caller (`NOT_FOUND`)
- `409` — Resource conflict, e.g., duplicate email (`CONFLICT`)
- `422` — Valid request shape, but SQL statement is rejected or plan format is unsupported (`UNSUPPORTED_SQL`, `INVALID_PLAN`)
- `429` — Rate limit or concurrent analysis limit exceeded (`RATE_LIMITED`, `CONCURRENCY_LIMIT_EXCEEDED`)
- `500` — Unexpected internal error (`INTERNAL_ERROR`)
- `502` — Target database connection/authentication/execution failure (`DATABASE_CONNECTION_FAILED`, `TARGET_QUERY_FAILED`)
- `504` — Target database query/connection timeout (`QUERY_TIMEOUT`)
