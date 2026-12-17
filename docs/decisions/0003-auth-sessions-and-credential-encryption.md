# ADR 0003: Authentication, Sessions & Credential Encryption

- **Status:** Accepted
- **Date:** 2026-12-17

## Decision

1. **Authentication:** Email + password hashed with Argon2id.
2. **Sessions:** Opaque 32-byte random session tokens stored in PostgreSQL as SHA-256 hashes (`sessions.token_hash`) and sent to clients solely via `HttpOnly` cookies (`queryn_session`), paired with `X-CSRF-Token` double-submit verification for state-changing routes.
3. **Target Credentials:** Target database passwords are encrypted at rest using AES-256-GCM (`CREDENTIAL_ENCRYPTION_KEY`, `CREDENTIAL_KEY_VERSION`) with per-encryption random 12-byte IVs and AAD bound to `(user_id, connection_id)`. Passwords are never returned after saving.
