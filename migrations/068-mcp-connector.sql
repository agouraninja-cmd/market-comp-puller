-- 068 · The Claude connector: OAuth clients, consents, codes, tokens and the
--       call ledger (2026-12-03)
-- Rules: mcp-oauth.js (what a registration, a code and a token must prove)
-- Plan:  docs/superpowers/plans/2026-12-03-mcp-connector.md §3-§4
--
-- A member adds https://compninja.co/mcp to Claude as a custom connector and
-- signs Claude in through OAuth 2.1. These five tables are the authorization
-- server's whole state: who registered (mcp_clients), who consented to what
-- (mcp_grants), the one-time codes (mcp_codes), the access and refresh tokens
-- (mcp_tokens), and a ledger of tool calls for the spend cap (mcp_calls).
--
-- DEPLOY ORDER IS SOFT. `MCP` defaults off, and with it off nothing reads
-- these tables but a password reset's revoke, which logs and moves on. With
-- `MCP=on` before this runs, every /oauth/*, /.well-known/oauth-* and /mcp
-- route answers 503 `not_ready`.
--
-- CREDENTIAL-CLASS, DB-ONLY (CLAUDE.md rule 4): there is no file fallback,
-- because Render erases its disk on every deploy and a token on that disk is
-- a member silently disconnected. Every secret is stored as its sha256 hash,
-- never the secret: a client secret, a code, an access token, a refresh
-- token. No loan figure, NOI, address or tool argument is stored anywhere
-- here (rule 6); the ledger keeps a tool's name and a report id, which is a
-- hash, never the address.
--
-- Account deletion cascades through user_id. A client's deletion (an unused
-- registration pruned after a day) cascades to its grants, and a grant's to
-- its codes and tokens.
--
-- PURELY ADDITIVE and idempotent: five new tables and their indexes.

create table if not exists mcp_clients (
  client_id text primary key,
  -- null for a public client ('none'); sha256 hex of the secret otherwise.
  secret_hash text,
  auth_method text not null default 'none'
    check (auth_method in ('none','client_secret_post','client_secret_basic')),
  -- The registrant's own words, cleaned and capped; shown escaped, never trusted.
  client_name text,
  -- Each one on the allowlist at registration (claude.ai or claude.com only).
  redirect_uris jsonb not null,
  created_at timestamptz not null default now(),
  -- Stamped when a member consents or a code is exchanged. Null for a day
  -- means nobody used it, and the next registration prunes it.
  last_used_at timestamptz
);
create index if not exists mcp_clients_unused_idx on mcp_clients (created_at) where last_used_at is null;
alter table mcp_clients enable row level security;

-- One consent. Tokens hang off it, so revoking it revokes them all.
create table if not exists mcp_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  client_id text not null references mcp_clients(client_id) on delete cascade,
  -- 'reports', or 'reports private_comps' when the member ticked the box.
  scope text not null,
  created_at timestamptz not null default now(),
  -- Consent plus 90 days; then the member is asked again.
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists mcp_grants_user_idx on mcp_grants (user_id, created_at desc);
alter table mcp_grants enable row level security;

create table if not exists mcp_codes (
  code_hash text primary key,
  grant_id uuid not null references mcp_grants(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  client_id text not null,
  redirect_uri text not null,
  code_challenge text not null,
  scope text not null,
  resource text not null,
  -- Ten minutes. Expired codes are deleted by the token endpoint itself.
  expires_at timestamptz not null,
  -- Set by the one atomic UPDATE that spends the code; a second spend finds
  -- it set and revokes the grant.
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists mcp_codes_expires_idx on mcp_codes (expires_at);
alter table mcp_codes enable row level security;

create table if not exists mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  grant_id uuid not null references mcp_grants(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  access_hash text not null unique,
  refresh_hash text unique,
  scope text not null,
  resource text not null,
  access_expires_at timestamptz not null,
  refresh_expires_at timestamptz,
  -- Set when the refresh token is traded for a new pair; presenting it again
  -- after that revokes the grant (reuse detection).
  rotated_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists mcp_tokens_grant_idx on mcp_tokens (grant_id);
create index if not exists mcp_tokens_user_idx on mcp_tokens (user_id);
alter table mcp_tokens enable row level security;

-- The spend ledger and audit trail. NEVER a tool's arguments.
create table if not exists mcp_calls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  grant_id uuid references mcp_grants(id) on delete set null,
  tool text not null,
  -- reportIdFor(): a hash, never the address.
  report_id text,
  -- True when the call bought a search (runCompSearch's kind === 'fresh').
  billed boolean not null default false,
  ok boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists mcp_calls_user_idx on mcp_calls (user_id, created_at desc);
alter table mcp_calls enable row level security;

-- Verify (zero rows = schema complete):
--   select t from unnest(array['mcp_clients','mcp_grants','mcp_codes','mcp_tokens','mcp_calls']) as t
--   where not exists (select 1 from information_schema.tables
--                     where table_schema = 'public' and table_name = t);
