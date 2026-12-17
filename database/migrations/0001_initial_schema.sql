CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(320) NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_users_email_unique ON users (LOWER(email));

CREATE TABLE sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_sessions_token_hash_unique ON sessions (token_hash);
CREATE INDEX idx_sessions_user_id ON sessions (user_id);
CREATE INDEX idx_sessions_expires_at ON sessions (expires_at);

CREATE TABLE connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
  database_name TEXT NOT NULL,
  username TEXT NOT NULL,
  ssl_mode VARCHAR(32) NOT NULL DEFAULT 'prefer'
    CHECK (ssl_mode IN ('disable', 'prefer', 'require', 'verify-full')),
  encrypted_credentials TEXT NOT NULL,
  encryption_key_version INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_tested_at TIMESTAMPTZ
);

CREATE INDEX idx_connections_user_id ON connections (user_id);

CREATE TABLE analyses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id UUID REFERENCES connections(id) ON DELETE SET NULL,
  connection_label VARCHAR(120),
  query_text TEXT NOT NULL,
  planning_time_ms NUMERIC,
  execution_time_ms NUMERIC,
  plan_json JSONB NOT NULL,
  normalized_plan JSONB NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  database_version TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_analyses_user_created_at ON analyses (user_id, created_at DESC);
CREATE INDEX idx_analyses_connection_id ON analyses (connection_id);

CREATE TABLE comparisons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  baseline_analysis_id UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
  compared_analysis_id UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_comparisons_distinct_analyses CHECK (baseline_analysis_id <> compared_analysis_id)
);

CREATE INDEX idx_comparisons_user_created_at ON comparisons (user_id, created_at DESC);
CREATE UNIQUE INDEX idx_comparisons_unique_pair
  ON comparisons (user_id, baseline_analysis_id, compared_analysis_id);
