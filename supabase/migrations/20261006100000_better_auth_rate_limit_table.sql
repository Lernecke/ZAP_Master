-- Migration: 20261006100000_better_auth_rate_limit_table.sql
-- Description:
--   Create public."rateLimit" table required by Better Auth's persistent
--   database-backed rate limiter (`rateLimit.storage = "database"`, NF01).
--   Enables RLS with no anon/authenticated policies and revokes direct client
--   privileges so only Better Auth's server-side PostgreSQL pool / service_role
--   can read and update rate-limit counters.

CREATE TABLE IF NOT EXISTS public."rateLimit" (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  count INTEGER NOT NULL,
  "lastRequest" BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_last_request
  ON public."rateLimit" ("lastRequest");

ALTER TABLE public."rateLimit" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public."rateLimit" FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."rateLimit" TO service_role;

COMMENT ON TABLE public."rateLimit" IS
  'Persistent server-side rate-limit buckets for Better Auth endpoints (NF01). Managed exclusively by Better Auth via server-side PostgreSQL connection; RLS enabled without anon/authenticated policies.';
