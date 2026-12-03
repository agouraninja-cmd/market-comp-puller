# Plan: a remote MCP server in CompNinja ("Connect Claude") for lender underwriting

All paths are under /home/user/market-comp-puller/. When a citation names only a file (for example `server.js:23829`), the file is /home/user/market-comp-puller/<file>. I read every cited line during this session and changed nothing.

---

## 0. Recommendations

1. **Transport.** Use stateless Streamable HTTP on `POST /mcp` with JSON-RPC 2.0.
   - Don't issue an `Mcp-Session-Id`. The spec allows this, and it means a deploy or a second instance loses nothing.
   - `GET /mcp` and `DELETE /mcp` return 405. Nothing needs a server-initiated stream: there are no subscriptions, sampling or list-changed events.
   - Answer with JSON, except that `run_comp_report` streams (`text/event-stream`) when the client accepts it.
2. **Authorization server.** Build an OAuth 2.1 authorization server into server.js with:
   - RFC 9728 protected-resource metadata, RFC 8414 authorization-server metadata and RFC 7591 dynamic client registration (DCR)
   - PKCE S256 only
   - refresh-token rotation with reuse detection
   - RFC 7009 revocation, RFC 8707 resource binding and the RFC 9207 `iss` parameter
   - **Redirect URIs must exactly match one of `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`.** That allowlist is what makes open DCR safe: anyone can register, but a code can only ever be delivered to Claude.
3. **Tokens.** Tokens are opaque and stored as sha256 hashes in Supabase (migration 068).
   - The tables are DB-only. Without a database the routes return 503 (rule 4), never a file fallback.
   - Tokens travel only in the `Authorization: Bearer` header. Never in a cookie, never in a URL.
4. **Gate.** Add a new `canUseConnector` flag in entitlements.js, mirroring `canBulkValue`.
   - True for Pro, a tester, a trial, admin and a firm seat. False on `PRO_ENABLED=off`, the free plan and vault_beta-only accounts.
   - Every tool call re-resolves `getEntitlements(user, reportId, false)`. It is never admin, and `x-admin-key` is never honoured (rule 1).
5. **`run_comp_report`** runs through a core extracted from `/api/comps` (`runCompReport`).
   - Validation, the free allowance, `DAILY_SEARCH_CAP`, the vault and firm reads and `finishReportForViewer()` are therefore the same code (rules 2, 3 and 5).
   - The figures come from `BULK.valueFromReport` with the same inputs `runBulkItem` passes (rule 17).
   - It adds a per-member spend cap (`MCP_DAILY_SEARCHES`) and an in-flight join.
6. **`collateral_check` runs on the server, in memory**, through `COLLATERAL.summarize` and `describe`.
   - The value range always comes from a CompNinja report reference, never from the caller.
   - This needs the rule 6 amendment in §7. It has its own off switch, `MCP_COLLATERAL`.
7. **Private and firm comps leaving for Anthropic are off by default.** A checkbox on the consent screen grants a `private_comps` scope.
   - Without the scope, report output passes through `BLEND.anonymizePrivateComps` after the valuation, so the figure is the member's own and no address leaves. `list_my_comps` is not offered.
   - This is an owner decision because it touches rule 7 (§8).
8. **`MCP` is off by default.** `MCP=on` is the launch and `MCP=off` the rollback.

---

## 1. Files

### New files
- /home/user/market-comp-puller/mcp.js — pure, server-side.
  - JSON-RPC parse and serialize, version negotiation.
  - `TOOLS`: schemas, annotations, output schemas. `INSTRUCTIONS` text.
  - `DISCLAIMER`, and `finishToolResult()`, the one wrapper every tool result passes through.
  - `SOURCE_LABELS`, a ⚠ mirror of index.html's `SOURCE_TIERS` labels (`index.html:23165-23173`).
  - `DEFAULT_LOOKBACK`, a ⚠ mirror of index.html's `RECOMMENDED_LOOKBACK` (`index.html:6277`). This makes an MCP report hit the same cache key as the browser's.
  - `shapeReport`, `shapeComp`, `shapeCollateral`, `shapeBulk`; SSE frame and progress builders.
- /home/user/market-comp-puller/mcp-oauth.js — pure.
  - Redirect allowlist and exact match; `validateRegistration`, `validateAuthorize`.
  - `pkceS256Ok` (uses `timingSafeEqual`); `mintSecret(prefix)`, `hashSecret`.
  - `consentMac` and `checkConsentMac`, on the HMAC and domain-separation pattern of `email-verify.js:89-117`.
  - Metadata builders, `wwwAuthenticate()`, `safeResumePath()`, scope parsing, TTL constants.
- /home/user/market-comp-puller/mcp-consent-page.js — pure renderer for the sign-in, not-entitled, consent and error pages.
  - Standalone HTML. Deliberately **not** `marketShell`: no rail, no instant-nav.js, never prerendered.
  - Everything is escaped. The only inline script is the password sign-in fetch.
- /home/user/market-comp-puller/migrations/068-mcp-connector.sql (§4).
- /home/user/market-comp-puller/.claude/rules/mcp.md (§11).
- Tests (§10).

### Existing files touched
- server.js (below)
- entitlements.js: `canUseConnector` in five branches
- bulk.js: `valueFromReport` also returns `confidence`
- migrations/verify.js (TABLES list near line 100) and migrations/APPLIED.md
- test/routes.test.js:2875-2897
- index.html: a small "Connected apps" block in Settings
- docs: CLAUDE.md, billing.md, report-and-valuation.md, accounts.md, bulk.md, the privacy policy copy

### server.js touch points

| Where | Change |
|---|---|
| Near the constants (after `EMAIL_VERIFICATION`, `server.js:1757`; banner in the style of `OWN_SALE`'s, `server.js:11007`) | `MCP_ON`, `MCP_COLLATERAL`, `MCP_REPORT_WAIT_MS`, `MCP_DAILY_SEARCHES`, `MCP_RESOURCE = SITE_URL + "/mcp"` (`SITE_URL`, `server.js:1328`), plus a startup-banner line. Require the three new modules beside the other requires. |
| `getSessionUser`, `server.js:2255-2326` | Extract the narrowed object (`server.js:2279-2324`) into `narrowSessionUser(user)`. **Define it between line 2326 and the `// Route guard: replies 401 itself` comment (`server.js:2327`)**, because test/routes.test.js:2886-2890 slices exactly that span. Update that test to name the new function. Add `userForBearer(req)` after it (below). |
| `deleteSessionsForUser`, `server.js:2248-2254` | Also call `revokeMcpGrantsForUser(userId)` (DB only; logs and never throws). Both callers then retire connectors along with devices: the Google take-back (`server.js:24536`) and the password reset (`server.js:24765`). |
| After `runCompSearch` (ends `server.js:12961`) | Add `countsDailyCapFor`, `normalizeReportInput` and `runCompReport` (§6.1). Add `recentPayloadFor(...)`, pulled out of `saveBulkValuationToRecents` (`server.js:13545-13577`), which then calls it byte-identically. |
| `vaultReadPayload`, `server.js:22701-22713` | Extract `ownCompsQuery(userId, {market, type, limit, offset})`, the query builder only. `vaultReadPayload` calls it, so its output is byte-identical. |
| `orgCompsForReport`, `server.js:23050-23080` | Split into `orgCompRowsFor(user, ent, {...})`, which throws, and `orgCompsForReport`, which wraps it and keeps returning `[]` on error (`server.js:23074-23078`) for the blend. |
| Request handler, after `bindRequestListeners(req)` (`server.js:23612`), before `// --- API endpoint ---` (`server.js:23613`) | `if (MCP_ON && isMcpPath(path)) return handleMcpRoutes(req, res);` covering `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize` (GET and POST), `/oauth/token`, `/oauth/revoke` and `/mcp`. When `MCP` is off it falls through to today's 404. It sits after the security headers (`server.js:23600`), `SHUTDOWN.track` (`server.js:23604`) and `routeWarm` (`server.js:23609`), so every MCP request gets the headers and is drained on deploy. |
| `/api/comps`, `server.js:23614-23918` | Refactor onto the core (§6.1). |
| `/auth/google`, `server.js:24436-24452`; callback `server.js:24454-24553` | Accept `?next=`, validated by `MCPOAUTH.safeResumePath`, and set an httpOnly Lax `cn_oauth_resume` cookie for 600 s, shaped like `gstateCookie` (`server.js:1947-1954`). On success redirect there instead of `"/"` (`server.js:24546`). Clear the cookie on every exit, including `fail()` (`server.js:24461-24465`). |
| `POST /api/bulk`, `server.js:27829-27999` | Extract `startBulkJob(user, ent, input)` returning `{status, body}`. The route keeps its IP limit and the `openBulk` ladder (`server.js:27796-27825`). |
| `/api/config`, `server.js:31051` (beside `canBulkValue`, `server.js:31148`) | Add `canUseConnector` and `mcp: MCP_ON`. Presentation only. |
| New account routes | `GET /api/account/connections` and `DELETE /api/account/connections?id=` (through `requireUser`, `server.js:2328`; scoped by user). |
| `DELETE /api/account`, `server.js:24699` | No change: the foreign keys cascade. Add a test. |

**`userForBearer(req)`:**
1. Reads `authorization: Bearer <tok>` only.
2. Hashes it with `sha256Hex` (`server.js:1885`).
3. Checks a `mcpTokenCache` shaped like `sessionCache` (`server.js:2229`, `2259-2265`), with a 60 s TTL. On a miss, reads `mcp_tokens?access_hash=eq.<h>&limit=1` and checks the grant is not revoked and the token not expired.
4. Calls `findUserById` (`server.js:2026`), which keeps returning whole rows (rule 16).
5. Stamps `REQUEST_CONTEXT.userId` exactly as `server.js:2275-2278` does.
6. Returns `{user: narrowSessionUser(row), grant}`.

The narrowed user carries `email_verified`, so a firm seat (found by email) and `provenEmail` work unchanged.

---

## 2. Protocol details (mcp.js plus the `/mcp` handler)

- **Body cap:** 64 KB. `bulk_value` with 50 addresses fits.
- **Authentication:**
  - Bearer only. With no token or a bad one: 401 with `WWW-Authenticate: Bearer resource_metadata="<SITE_URL>/.well-known/oauth-protected-resource/mcp"`, plus `error="invalid_token"` when a token was presented.
  - **`cn_session` is ignored on `/mcp`**; otherwise any web page could POST tool calls with the member's cookie.
  - `x-admin-key` and `cn_admin` are ignored (rule 1).
- **Origin header:** if present and not `https://claude.ai`, `https://claude.com` or `SITE_URL`, answer 403 (the spec's DNS-rebinding rule). An absent Origin is allowed, since Anthropic's backend calls server to server.
- **Protocol versions:**
  - Support `2025-11-25`, `2025-06-18` and `2025-03-26`. Check this list against the spec current at build time.
  - `initialize` echoes the client's version if supported, otherwise the newest.
  - On later requests an unknown `MCP-Protocol-Version` is a 400. An absent header is treated as 2025-03-26, as the spec says.
- **Methods:**
  - `initialize`; `notifications/initialized` (202, no body); `ping` → `{}`; `tools/list`; `tools/call`.
  - `notifications/cancelled` returns 202 and is ignored. A paid search finishes into the cache, which is /api/comps' stance at `server.js:13732-13734`.
- **Errors:**
  - A JSON array → -32600, since batching was removed in 2025-06-18.
  - Unknown method → -32601. Bad arguments → -32602. Bad JSON → -32700.
  - **Business refusals** (not Pro, a limit, not found, verify your email) are a tool result with `isError: true` and one plain sentence, so Claude can tell the member what happened.
- **`initialize` result:** `capabilities: {tools: {listChanged: false}}`, `serverInfo: {name: "compninja", title: "CompNinja", version}`, and `instructions`. The instructions say:
  - every figure is an automated estimate, not an appraisal or a bank evaluation, and the disclaimer is to be quoted;
  - nothing is called "verified" unless a comp's badge says Verified (rule 8);
  - a value led by the building's own sale is never a measure of accuracy (rule 17);
  - each `run_comp_report` on a new address is a billed search, so prefer `get_report`.
- **The run stream.** For `tools/call run_comp_report`, when `Accept` includes `text/event-stream`:
  - Use openSse's headers and its 2 KB flush (`server.js:13710-13719`).
  - The heartbeat must be an SSE comment (`: keepalive`) every 15 s. **Do not reuse `openSse` as it is**: its heartbeat is `event: ping` with data `{}` (`server.js:13729`), which is not a JSON-RPC message.
  - Send `notifications/progress` only when `params._meta.progressToken` is set. `progress` is elapsed seconds and only rises; `total` is `max(typical, elapsed+5)` from `searchPaceNow()`. The `message` carries a phase and counts only, never comp details.
  - The final frame is `event: message` with the JSON-RPC response.
  - Every other call answers plain JSON.
- **Rate limits** are keyed by user (`rateLimited("mcp:"+user.id, …)`, `server.js:1709`), **never by IP**. `clientIp` (`server.js:1700`) would be Anthropic's shared egress for every Claude user.

---

## 3. The OAuth flow, step by step

**Step 0. Adding the connector.** The member (or a Claude Enterprise org owner, once for the whole org) adds `https://compninja.co/mcp` as a custom connector. Each underwriter then connects with their own CompNinja login, so entitlements are per person: Pro seats, or a firm seat through `firmSeatSubscriptionFor`.

**Step 1. Discovery.** Claude POSTs to `/mcp` with no token and gets the 401 with `resource_metadata`.

**Step 2. `GET /.well-known/oauth-protected-resource/mcp`** (also served at the bare path) returns:
```
{ resource: "<SITE_URL>/mcp", authorization_servers: ["<SITE_URL>"],
  scopes_supported: ["reports","private_comps"], bearer_methods_supported: ["header"],
  resource_name: "CompNinja" }
```
CORS `*` is set on the two metadata documents only. They are GET-only and carry no credentials.

**Step 3. `GET /.well-known/oauth-authorization-server`** returns:
```
issuer = SITE_URL
authorization_endpoint = /oauth/authorize
token_endpoint = /oauth/token
registration_endpoint = /oauth/register
revocation_endpoint = /oauth/revoke
response_types_supported ["code"]
grant_types_supported ["authorization_code","refresh_token"]
code_challenge_methods_supported ["S256"]
token_endpoint_auth_methods_supported ["none","client_secret_post","client_secret_basic"]
scopes_supported
authorization_response_iss_parameter_supported true
```

**Step 4. `POST /oauth/register` (DCR).**
- Every `redirect_uri` must be on the allowlist, string for string. `claude.ai.evil.com`, `http://`, a trailing slash, an added query or a fragment are refused with `invalid_redirect_uri`.
- A public client gets no secret. A `client_secret_*` method gets a secret, stored as its sha256 hash and compared with `secretMatches` (`server.js:1538`).
- `client_name` is stored as untrusted text (capped and stripped of control characters).
- Returns 201 with `client_id`, `client_id_issued_at` and, when applicable, `client_secret`.
- Limited by a global `rateLimited("oauthreg", …)`, **not per IP** (Claude registers from shared IPs).
- Unused registrations older than 24 h are pruned on the request itself. This is request-driven, not a timer (rule 12).

**Step 5. `GET /oauth/authorize?response_type=code&client_id&redirect_uri&code_challenge&code_challenge_method=S256&state&scope&resource`.**
- **Bad client or bad redirect** renders an error page and never redirects (RFC 6749 §4.1.2.1).
- **Other bad parameters** redirect with `error=invalid_request&state&iss`. `plain` PKCE is refused. `resource`, when given, must equal `MCP_RESOURCE`.
- **No session** renders a sign-in page:
  - An inline email and password form that does `fetch POST /api/account/login` (same origin; the route at `server.js:24336` sets `cn_session`), then reloads.
  - "Continue with Google" goes to `/auth/google?next=<this path and query>`. It comes back here through `cn_oauth_resume`, which is needed because the callback always lands on `"/"` (`server.js:24546`) and `EMAILVERIFY.safeNext` allows only `/r/<id>` (`email-verify.js:125-128`).
- **Signed in but `!ent.canUseConnector`** renders "Connecting Claude is part of Pro", with a plans link and a Cancel that sends `access_denied`. When the reason is an unconfirmed email in a firm, it says "Confirm your email" instead.
- **Entitled** renders the consent page:
  - "Signed in as … · Not you? Sign out"; the client name (escaped) and the host it returns to (claude.ai).
  - What Claude can do: run reports (each new address is a billed search, N a day); read your saved searches, properties and reports shared with you; check a loan against a report (figures used once, never stored).
  - **An unticked box: "Also let Claude read your own comps and your firm's shared comps. They would leave CompNinja for Anthropic."**
  - Allow and Cancel. Hidden fields: the authorize parameters plus `csrf`.
- **This GET writes nothing.** A code is minted only on POST, so a prerender or speculative render cannot write (rule 15). The page is not a rail tab, not in `WARM_TAB_SET`, `no-store`, and `x-robots-tag: noindex`.

**Step 6. `POST /oauth/authorize`** (form-urlencoded):
1. `Origin` (or `Referer`) must be the `SITE_URL` origin, and the session must exist.
2. `csrf = HMAC(derived key, "mcp-consent:"+sha256(session token)+":"+client_id+":"+redirect_uri+":"+code_challenge+":"+exp)`, 15-minute life, checked in constant time. `SameSite=Lax` on `cn_session` (`server.js:1937-1939`) already keeps the cookie off cross-site POSTs; the HMAC is the second lock.
3. Re-validate every parameter and re-check `canUseConnector`.
4. Create an `mcp_grants` row (scope `reports`, plus `private_comps` if ticked).
5. Mint a 32-byte code and store its hash, bound to client, redirect, challenge, user, scope and resource, with a 10-minute expiry.
6. Return `302 redirect_uri?code=…&state=…&iss=<SITE_URL>` with `no-store`. Cancel returns `error=access_denied`.

The CSP needs no change. `security-headers.js:58` sets `frame-ancestors 'self'; base-uri 'self'; object-src 'none'` plus `X-Frame-Options: SAMEORIGIN`, so the consent page cannot be framed (clickjacking). There is no `script-src`, so the inline sign-in script runs. **Do not add `form-action 'self'`**: Chrome applies it to the redirect after a form POST, which would block the 302 to claude.ai.

The authorization code necessarily rides the redirect query (RFC 6749). It is single-use, lasts 10 minutes and is bound to PKCE. Access and refresh tokens are only ever in POST bodies and Authorization headers.

**Step 7. `POST /oauth/token`, `grant_type=authorization_code`:**
1. Consume the code atomically: `PATCH mcp_codes?code_hash=eq.X&used_at=is.null` with `prefer: return=representation`. That is one `UPDATE … WHERE used_at IS NULL RETURNING`, and the fake supports it (`test/helpers/fake-supabase.js:111`, `360-373`).
2. Check `client_id`, exact `redirect_uri`, `S256(verifier) == challenge`, expiry and `resource`, plus client authentication for a confidential client.
3. **If the code was already used**, revoke its grant (and so every token) and answer `invalid_grant`.
4. Return `{access_token (1 h), token_type: "Bearer", expires_in, refresh_token (30 d), scope}` with `cache-control: no-store` and `pragma: no-cache`.
5. Expired codes are deleted on this request. Rate limited per `client_id`.

**Step 8. Refresh.** `grant_type=refresh_token` rotates atomically (`PATCH …refresh_hash=eq.X&rotated_at=is.null&revoked_at=is.null`). A rotated token presented again revokes the whole grant. A grant expires 90 days after consent, after which the member consents again (`SESSION_TTL_MS`'s 90 days, `server.js:1882`). Refresh does not check Pro: a lapse refuses calls, and the connection survives a resubscribe.

**Step 9. Revocation:**
- `POST /oauth/revoke`
- Settings → Connected apps → Disconnect (revokes the grant)
- password reset and the Google take-back, through `deleteSessionsForUser`
- account deletion, by cascade

Revocation also clears `mcpTokenCache` in-process.

---

## 4. Data model: migrations/068-mcp-connector.sql

The header follows 067's format.
- **Deploy order is soft.** `MCP` defaults off. With `MCP=on` before the migration has run, the routes answer 503 `not_ready`.
- **Credential-class, DB-only (rule 4).** Every secret is a sha256 hash. No loan figure, NOI, address or tool argument is stored (rule 6).
- **Purely additive and idempotent.** Row-level security is on for every table, and there is a verify query.

```sql
create table if not exists mcp_clients (
  client_id text primary key,
  secret_hash text,                          -- null: public client ('none')
  auth_method text not null default 'none'
    check (auth_method in ('none','client_secret_post','client_secret_basic')),
  client_name text,                          -- the registrant's words, shown escaped
  redirect_uris jsonb not null,              -- each on the allowlist at registration
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create table if not exists mcp_grants (      -- one consent; tokens hang off it
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  client_id text not null references mcp_clients(client_id) on delete cascade,
  scope text not null,                       -- 'reports' or 'reports private_comps'
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,           -- consent + 90 days
  last_used_at timestamptz,
  revoked_at timestamptz
);
create table if not exists mcp_codes (
  code_hash text primary key,
  grant_id uuid not null references mcp_grants(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  client_id text not null,
  redirect_uri text not null,
  code_challenge text not null,
  scope text not null,
  resource text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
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
  rotated_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists mcp_calls (       -- spend ledger and audit trail; NEVER arguments
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  grant_id uuid references mcp_grants(id) on delete set null,
  tool text not null,
  report_id text,                            -- reportIdFor(): a hash, never the address
  billed boolean not null default false,     -- runCompSearch kind === 'fresh'
  ok boolean not null default true,
  created_at timestamptz not null default now()
);
-- indexes: mcp_grants(user_id, created_at desc); mcp_tokens(grant_id); mcp_tokens(user_id);
-- mcp_codes(expires_at); mcp_clients(created_at) where last_used_at is null;
-- mcp_calls(user_id, created_at desc)
```

- Token formats are prefixed for secret scanners and log greps: `cnmcp_at_…`, `cnmcp_rt_…`, `cnmcp_c_…`, each with 32 random bytes in base64url (`createSession`'s generator, `server.js:2216`).
- Housekeeping: add the five tables to the `TABLES` list in migrations/verify.js (near line 100), which test/migrations.test.js reads. Add a "NOT YET APPLIED" row to migrations/APPLIED.md.
- Two findings in APPLIED.md: **066 has no row at all, and 067 is still "NOT YET APPLIED".**

---

## 5. Entitlements and spend

**`canUseConnector` in entitlements.js:**

| Branch | Lines | Value |
|---|---|---|
| admin | 357-372 | true |
| `!enabled` (`PRO_ENABLED=off`) | 399-439, beside `canBulkValue: false` at 407 | **false**: an unmetered spend door, bulk's argument |
| tester | 493-522 | true (`pro_tester` counts as Pro) |
| trial | 564-571 | true (owner's call; recommended, because a trial is full Pro everywhere) |
| subscription | 668-715, beside `canBulkValue: pro` at 675 | `pro` |

- The firm-seat fallback in `getEntitlements` (`server.js:3889-3959`) carries it automatically. Add the cases to test/entitlements.test.js.
- **Rule 1 holds.** No tool tests a plan name; each asks `ent.canUseConnector`, `ent.canUseVault` or `ent.canBulkValue`.

**The free allowance.** The core calls `ENT.canRunReport` (entitlements.js:754-757) and `recordReportRun` (`server.js:3639`) exactly as /api/comps does. Because MCP is Pro-only these never bite today, but they hold if the owner ever opens MCP wider.

**`DAILY_SEARCH_CAP`** (`server.js:1403`) uses the same expression, `countsDailyCapFor(ent, false) = (!ent.pro || ent.trial === true)`, taken from `server.js:23829`. A trial therefore counts.

**`BULK_DAILY_ADDRESSES`** (`server.js:1422`): `bulk_value` goes through `startBulkJob`, so `bulkAddressesUsedToday` (`server.js:13235`) and the one-live-job rule apply unchanged.

**New: `MCP_DAILY_SEARCHES`** (default 40). Pro skips the site cap because a human types one address at a time. An agent in a loop is bulk's spend-amplifier problem (bulk.md), so:
- Count billed `mcp_calls` today and check before the search. It fails open on a read error, like `bulkAddressesUsedToday`.
- At most 3 concurrent `run_comp_report` calls per member (`BULK_CONCURRENCY`'s number, `server.js:13000`).

---

## 6. Tools

### 6.0 The envelope (`finishToolResult` in mcp.js)

Every result, error results included, carries:
- `disclaimer`: "Automated estimate by CompNinja from public records, listings, news and any of your own comps shown. It is not an appraisal and not a bank evaluation, and must not be relied on in place of one."
- `report_id`: `reportIdFor({address, type})` from report-id.js, the id exports and unlocks use.
- `as_of`: an ISO date, the valuation date `valueFromReport` was given; for a stored report, its `meta.generatedAt`, read the way `asOfOf` does (`index.html:7764`).
- `ref`, a typed handle: `recent:<uuid>`, `property:<uuid>`, `share:<id>` or `bulk:<uuid>`.
- `open_url`: `${SITE_URL}/?recent=<id>` and similar. Opening it needs sign-in; it is not a token.

Content is returned as `content: [{type:"text", text: <2-4 line summary + disclaimer>}, {type:"text", text: JSON}]` plus `structuredContent`, which must match `outputSchema`. Every output schema requires `disclaimer`, `report_id` and `as_of`.

**A comp:**
```
{ address, date, transaction, price, size_sqft, price_per_sqft, cap_rate, distance_mi,
  source,        // label: VALUATION.tierOf (valuation.js:205-208) -> SOURCE_LABELS
  source_type, source_url /* http(s) only, else null */, private, firm? }
```
- "Verified" comes only from `tierOf`'s server-stamped `comp.verified` (rule 8). An unknown type is "Estimate".
- A firm comp reads "<Firm> (shared)", from `toFirmReportComp`'s `firm` field (`blend-comps.js:229-237`).
- At most 25 comps in a result.

### 6.1 `run_comp_report`: billed; `readOnlyHint` false, `openWorldHint` true, `destructiveHint` false

```json
{"type":"object","additionalProperties":false,"required":["address","property_type"],
 "properties":{
  "address":{"type":"string","minLength":8,"maxLength":200,
    "description":"One building's street address WITH city and state, e.g. '1200 W Industrial Blvd, Dallas, TX 75212'. No unit numbers."},
  "property_type":{"enum":["Industrial","Office","Retail","Multifamily","Land","Residential"]},
  "transaction_focus":{"enum":["both","sales","leases"],"default":"both"},
  "lookback_months":{"type":"integer","minimum":1,"maximum":120,
    "description":"Omit for the type's recommended window (the report page's)."},
  "building_sf":{"type":"number","exclusiveMinimum":0,"maximum":20000000},
  "asking_price":{"type":"number","exclusiveMinimum":0,
    "description":"Weights comps of a similar price. Never sent to the search."},
  "market_note":{"type":"string","maxLength":200},
  "details":{"type":"object","additionalProperties":{"type":["string","number"]},
    "description":"Per-type facts (e.g. clear_height, dock_doors, building_class, units, lot_acres); other keys are dropped."}}}
```

The property types are `VAULT.PROPERTY_TYPES` (`broker-vault.js:85`).

**Output:**
- `value {low, likely, high, currency, basis: comps | comps_and_own_sale | own_sale, psf_low/likely/high, size_sqft, size_source}`
- `comps_only {low, likely, high}`
- `own_sale` (from `valueFromReport`)
- `confidence {level, reason, sentence} | null`
- `comps[]`, and `private {count, included}`
- `served_from_cache`, `lookback_months`, `ref`, `open_url`, plus the envelope

**How it reaches existing code. The core first: three functions after `runCompSearch`:**
- `countsDailyCapFor(ent, internal)`: `server.js:23829`.
- `normalizeReportInput(raw, ent, internal)`: `server.js:23686-23699` verbatim (clamps, `maxComps` default 12, `sanitizeSubjectDetails`).
- `runCompReport({user, ent, internal, input, skipCache, experiment, onBilledStart, onProgress})`:
  1. Vault rows (`server.js:23711-23715`) and firm rows (`server.js:23721-23725`), taking `user` instead of `getSessionUser(req)`.
  2. The `report_limit` check (`server.js:23787-23798`, including its `logEvent`), thrown as `err.code = "report_limit"`.
  3. `reportKey` (`server.js:23799`) and `corpusRadiusRows` (`server.js:23801-23803`).
  4. `runCompSearch` (`server.js:23813-23851`). `daily_cap` propagates.
  5. `finishReportForViewer` (the ctx from `server.js:23736-23740`).
  6. `recordReportRun` (`server.js:23877-23883`) with the passed `user`.
  7. Returns `{served, searched, reportKey}`.

**What the /api/comps route keeps:**
- the password gate, the IP limit and the parse
- `entitlementsFor` and `internal` (`server.js:23645-23668`)
- the stream flag, the 400 and the 500
- **the guest gate, moved above the core.** It is observably identical: for a null user both private reads return `[]`. That holds for `orgCompsForReport` (`server.js:23053-23054`); confirm the same of `vaultCompsForReport` (`server.js:22873`) when building.
- `guardComp` and the SSE stream
- `consumeGuestSearch` after the core
- the mapping of `report_limit` to 403 and `daily_cap` to 429
- the error path (`server.js:23886-23915`)

The existing test/routes.test.js and test/report-limit-run.test.js pin the route. Add one test that the guest-gate 403 still comes before `report_limit`.

**The tool's steps:**
1. Validate against the schema.
2. Run `BULK.parseAddressList(address, {max: 1})` (`bulk.js:213`), so bulk's "one property" refusals apply. Run `VALUATION.missingCity` (`valuation.js:1676`), the report form's rule. Nothing is billed for either.
3. `ent = getEntitlements(user, reportIdFor(...), false)`; refuse without `canUseConnector`.
4. Check the `MCP_DAILY_SEARCHES` ledger and the concurrency limit.
5. **In-flight join.** A `joinExploreJob`-shaped map (`server.js:9082-9101`) keyed `user|reportKey|months|txFocus|size|note|details`. A finished result is kept for 10 minutes, because an archive-assisted report is deliberately not cached (`server.js:12940-12957`) and a re-call would otherwise bill again.
6. Call `runCompReport` with `input.months = args.lookback_months ?? MCP.DEFAULT_LOOKBACK[type]`.
7. **Value from `served`, never from `searched.report`** (rule 2). Use `BULK.valueFromReport(served, …)` with the options of `server.js:13433-13447`: `subjectSizeSqft`, `asOf`, `note`, `propertyType`, `askingPrice`, `address`, `txFocus`, `netLease: VALUATION.isNetLease(type, details)`, `ownSaleOff: !OWN_SALE` (`server.js:11006`). These go through `valueWithOwnSale` (rule 17).
   - Leases-only: `value` is null with reason `leases_only` (a rent range through `MARKETSNAP.rentFromComps` is a small v1.1).
   - **Net lease: no $/SF value.** Flow 3i shows $/SF valued a leased pad at about 30% of its price. Return `VALUATION.capRateBand(served.comps)` (`valuation.js:1048`) with reason `net_lease_needs_noi`.
8. `confidence`: `bulk.js` `valueFromReport` gains `confidence: VALUATION.confidenceGrade(comps, {subjectSF: sizeSqft, asOf, subjectYear, propertyType, radiusMiles, subjectPsf, subjectConstruction})` (the same options as `bulk.js:463-472`).
   - **null whenever `led.anchored`, at any weight.** That is the hero's rule: `led = own && own.anchored` gates `drawConfidence` (`index.html:9361-9365`), not `ownSaleLeads`' 0.5 (`index.html:7843`).
   - null for leases and net lease. Outside Industrial, Office and Retail the grade is already null (`valuation.js:668`).
   - This also closes flow 3m's "Not done: bulk rows".
9. File it under recents, the way bulk does: `saveRecentSearch(user.id, {address, property_type, payload: recentPayloadFor(…), verifiedKey: ""})` (`server.js:2911`, `13585-13588`), then `logEvent("recent_add", {source: "mcp"})`.
10. Write the ledger row (`billed = searched.kind === "fresh"`) and `logEvent("mcp_tool", {source: "run_comp_report", prop_type, market, cached, duration_ms, plan})`. These dimensions are all in `logEvent`'s allowlist (`server.js:19881-19910`).
11. **Egress.** Without the `private_comps` scope, `BLEND.anonymizePrivateComps(served)` (`blend-comps.js:364-375`) runs **after** the valuation. The figure still counts the member's own comps, as on their screen, and the output carries basis rows and `private_count` only.
12. **Errors.** `daily_cap` uses the site-limit sentence (`server.js:23853-23857`). Everything else goes through `clientErrorMessage(err)` plus `logEvent("search_failed")`, as at `server.js:23898-23906`.

**Timing.** Stream with progress. Past `MCP_REPORT_WAIT_SECONDS` (default 100; **measure claude.ai's tool timeout before launch**), answer `{status: "running", retry_after_seconds}` with the sentence "Call run_comp_report again with the same inputs; it joins the search in progress at no extra cost". The search continues and lands in the cache.

### 6.2 `get_report({ref})`: read-only, idempotent

| ref | Read |
|---|---|
| `recent:` | `getRecentItem(user.id, id)` (`server.js:2865`). The payload is null past `RECENTS_PAYLOAD_MAX` (`server.js:2848`); then say so and point to `run_comp_report`, which re-serves from the cache. |
| `property:` | `getPortfolioItem(user.id, id)` (`server.js:2751`) |
| `share:` | `getShareRecord(id)` (`server.js:5459`), re-read on every call, then `REPORTACCESS.canReadShare({share, viewers, user, orgIds: await activeOrgIdsFor(user)})` (`server.js:5798`). Reasons such as `verify_required` become sentences. Never cached (rule 5). |
| `bulk:` | `getBulkJob` and `listBulkItems` (`server.js:13195`, `13201`), then `bulkItemRow` (`server.js:13133`) and `bulkProgressFor` (`server.js:13093`). Each row carries `ref: recent:<recent_item_id>`. |

**Every stored payload passes through `sharedPayloadForReader` (`server.js:5423`) before anything is read from it.** That strips `SHARE_PRIVATE_ASSUMPTIONS` (`server.js:5410`) and `meta.subject.noi`, so a portfolio row's debt and NOI never leave (rule 6's "share-from-portfolio must strip them").

The value is then re-derived with `BULK.valueFromReport`, using `meta.generatedAt`, `meta.subject` and `meta.curation.ownSaleOff`.

It never reads `search_cache` (rule 2).

**Known gap:** the member's curation exclusions and added comps are not applied. That needs index.html's comp-key function, which would be a ⚠ pair. When `meta.curation` holds exclusions, v1 says "as searched, before your edits".

### 6.3 `list_reports({source: recent|properties|shared_with_me|my_shares|bulk|all, query?, limit<=50})`: read-only

It reads `listRecents` (`server.js:2851`), `listPortfolio` (`server.js:2739`), `listSharesForViewer` (`server.js:5646`; `provenEmail`-gated, rule 16), `listSharesForOwner` (`server.js:5634`) and `listBulkJobs` (`server.js:13188`).

Each item: `ref`, `address`, `property_type`, `updated_at`/`as_of`, `report_id`, `has_report`, and `value_likely` when a stored snapshot carries one. No payloads are read.

### 6.4 `list_my_comps({market: "City, ST", property_type, transaction?: sale|lease|any, months?, source?: mine|firm|both, limit<=100})`: read-only

**Listed only when the grant has `private_comps` and `ent.canUseVault`.**

- **Mine:** `sbRequest("GET", ownCompsQuery(user.id, …))`. The query is extracted from `server.js:22703-22713`, so `user_id` comes first and nothing is widened (rule 3).
  - Then `attachPropertyCoords(user.id, rows, {backfill: false})` and `BFACTS.applyFacts` (`server.js:22765-22767`), then `VAULTAPI.toApiComps` (`vault-api.js:208`).
  - Then `MCP_COMP_FIELDS`, which drops `user_id`, `upload_id`, `address_key`, `dedupe_key` and **`notes`**. A note is written for the broker; the comp sheet's rule in vault.md excludes notes for the same reason.
- **Firm:** `orgCompRowsFor`, the throwing half of `server.js:23050-23080`.
  - `ORG.activeOrgIds(orgMembershipsFor(user))` is `provenEmail`-gated, and the caller's own rows are excluded.
  - Then `BLEND.toFirmReportComp`.
- **A failed read is an error, never an empty list.** Vault.md's rule: an outage must not read as "you have no comps".
- The market is canonicalised the way vault upload's `completeWith` is.

### 6.5 `collateral_check({report_ref, loan_amount, purchase_price?, ltv_limit_pct?})`: `readOnlyHint` true, idempotent

1. Resolve `report_ref` with `get_report`'s resolver; refs from `run_comp_report` work too. **The range is always that report's** low, likely and high. A caller-supplied range is refused: "It quotes the hero's own figures, never a fourth" (report-and-valuation.md).
2. Numbers must be finite and greater than 0. The limit goes through `COLLATERAL.limitPct`.
3. `s = COLLATERAL.summarize({loan, price, limitPct, value: {low, likely, high}})`, then `COLLATERAL.describe(s, {money: <formatter in the report's currency>})`. `whose` defaults to "this report's" (`collateral-check.js:251`).
4. When `own_sale.anchored`, also give the loan against `comps_low/likely/high`, as the card does.
5. **Output:** `verdict` (covered, depends, stretch or short), the three scenarios' LTVs and limits, `required_value`, `cushion_pct`, `price_ltv_pct`, `price_binds`, the module's sentences, and the pinned words "a pre-screen against an automated estimate, not an appraisal and not a bank evaluation".
6. **Nothing is kept.**
   - The ledger row is `{tool: "collateral_check", report_id}`.
   - `logEvent("mcp_tool", {source: "collateral_check"})`; its allowlist has no slot for a figure.
   - The arguments never enter an `Error` message, a `console` line, a cache, the model or a report.

### 6.6 `bulk_value({addresses[1..50], property_type, transaction_focus?, lookback_months?, market_note?, label?})`: billed, asynchronous

- Calls `startBulkJob(user, ent, {text: addresses.join("\n"), …})`, extracted from `server.js:27829-27999`. Every refusal therefore holds:
  - `parseAddressList` with `ent.bulkMaxAddresses`
  - one live job (`job_running`)
  - `BULK_DAILY_ADDRESSES` (`daily_limit`)
  - the provider key, and `reapStalledBulkJob`
  - then `runBulkJob` fire-and-forget (`server.js:13597`)
- Returns `ref: bulk:<id>`, `total`, the refused lines with reasons, `left_today`, the estimate from the job's `pace`, and the `/bulk` link.
- Status comes from `get_report("bulk:<id>")`. Rate limit `"mcpbulk:"+user.id`.

### 6.7 Proposed next tools (not v1)

1. **`market_snapshot({city, state, property_type})`.** `getMarketPage(slug)` (`server.js:1107`) with `slugFor` (`market-build.js:54`). Public, free, no search billed. The best first follow-up.
2. **`appraisal_check({report_ref, appraised_value})`.** Where an appraisal sits against Low to High, using `VALUATION.outlierOf`'s 25% rule ("worth a look", never "wrong"). Same in-memory treatment as collateral (rule 6 class).
3. **`comps_nearby({address, property_type})`.** Public corpus rows only (rule 3), no billed search. A quick sanity check.

---

## 7. Rule 6: recommendation and exact amendments

**Recommendation: compute on the server.**
- The verdict and its sentences already belong to one tested module with three callers. Claude's own arithmetic would be a fourth, unpinned voice telling a bank "Covered", without the lesser-of-price and `priceBinds` rules.
- The member's assistant already holds the loan figures by the member's choice, so the server adds no new party, only a stateless calculator.
- `report_ref` ties the range to CompNinja's own report.

**Fallback if the owner declines:** `MCP_COLLATERAL=off` drops the tool. `get_report` still returns Low, Likely and High, and the instructions tell Claude to say it is not CompNinja's check. Rule 6 then needs no change.

**CLAUDE.md rule 6 (lines 138-149): replace the last sentence onward with:**

> … `/comps`' loan check holds its loan, price and limit in the page's memory alone: no request, no storage. **One server door, since <date>: the Claude connector's `collateral_check` (`/mcp`).** A member's own assistant may send a loan, a purchase price and an LTV limit in that one tool call; the server reads them into `COLLATERAL.summarize` in memory, against the range of a CompNinja report named by `report_ref` (never a range the caller supplies), answers, and drops them. They are never stored, logged, cached, put in an analytics event or the connector's call ledger, sent to the search model or written to a report, and no other tool accepts them. Every stored report the connector serves (a recent search, a portfolio row, a share) goes out through `sharedPayloadForReader`, so a stored NOI or loan never leaves through it. [report-and-valuation.md, vault.md, mcp.md]

**report-and-valuation.md, Collateral Check card:**
- In "The words are the module's too", after "A third caller since 2026-11-14 …", add: "**A fourth since <date>:** the Claude connector's `collateral_check` (mcp.md), with the default `whose`."
- At the end of the "Private, by living in `debt`" bullet, append:

> **The one server exception is the Claude connector (mcp.md, never-break rule 6):** `collateral_check` takes a loan, price and limit from the member's own assistant, computes with the same `summarize`/`describe` in memory, and keeps nothing; the value range it reads is the named report's own, so it quotes the hero's figures, never a fourth.

**Rule 1 addition:** "`/mcp` resolves entitlements with `getEntitlements(user, reportId, false)` and honours neither `x-admin-key` nor the admin cookie."

---

## 8. Private comps and rule 7 (owner decision)

Rule 7 (CLAUDE.md:150-155) lets a private comp's address reach a third party only through two named server doors. A tool result carrying the member's own or a colleague's comp addresses to Anthropic would be a third.

**Recommendation:**
- Default off: reports are anonymized after valuation, and `list_my_comps` is hidden.
- The consent-screen checkbox grants `private_comps`. If the owner accepts that, amend rule 7: "… and, since <date>, a member's own Claude connector when they ticked 'include your comps' at consent: their own and their firm's shared comps go to their assistant in a tool result, never in a URL (mcp.md)."
- **Firm comps are a harder case.** The colleague who shared a deal never agreed to an AI vendor seeing it. Option: firm comps stay anonymized even with the scope until a firm-level setting exists. My lean is that, for v1.

---

## 9. Environment flags

| Variable | Default | Meaning |
|---|---|---|
| `MCP` | off | Turns on `/mcp`, `/oauth/*` and `/.well-known/oauth-*`; off answers 404. Needs migration 068 and a database (503 `not_ready` otherwise). Startup banner says which state it is in. |
| `MCP_COLLATERAL` | on (with `MCP`) | Offers `collateral_check`; off removes it (rule 6 lever) |
| `MCP_REPORT_WAIT_SECONDS` | 100 | How long `run_comp_report` streams before answering "running" |
| `MCP_DAILY_SEARCHES` | 40 | Per-member billed connector searches per UTC day (spend backstop, like `BULK_DAILY_ADDRESSES`) |

Test runs need no redirect override: the suite reads the `Location` header and never follows it to claude.ai.

---

## 10. Tests

All subtests are written `async (t)` (test/subtest-teardown.test.js).

**Pure tests:**
- **test/mcp.test.js**
  - Parse errors: -32700, arrays -32600, unknown method -32601, notifications get 202.
  - Version negotiation.
  - Every tool's output schema requires `disclaimer`, `report_id` and `as_of`, and every handler returns through `finishToolResult`.
  - `shapeComp` gives "Verified" only for `verified: true`; an unknown type is "Estimate".
  - `SOURCE_LABELS` and `DEFAULT_LOOKBACK` equal index.html's, evaluated from the file (the ⚠ pairs).
  - Confidence is null when `own_sale.anchored` at weight 0.3.
  - Net lease gives no `value`.
  - Without the scope there is no private address, and the value is unchanged.
  - No output or instruction says "accura".
- **test/mcp-oauth.test.js**
  - The RFC 7636 appendix B PKCE vector.
  - Redirect allowlist negatives: subdomain trick, `http://`, trailing slash, query, fragment, case.
  - `safeResumePath` negatives: `//evil`, `https://`, `/oauth/authorize@evil`, CR/LF, more than 2 KB.
  - Consent MAC binding and expiry; metadata shapes; scope parsing.
- **test/entitlements.test.js:** `canUseConnector` per branch, including firm seat, vault_beta-only and `PRO_ENABLED=off`.
- **test/routes.test.js:2875-2897:** also scans `narrowSessionUser`.
- **test/migrations.test.js:** picks up 068 through the `TABLES` list; the existing destructive-statement check covers it.

**Run suite: test/mcp-run.test.js.** It boots server.js with fake-supabase plus the stub provider, following test/bulk-run.test.js's `startStubProvider` and env. It covers:
1. `MCP` unset: everything 404s. `MCP=on` with no Supabase: 503s.
2. Both metadata documents; DCR refuses a foreign redirect and accepts Claude's.
3. **Authorize while signed out:** the sign-in page appears, and every fake table is unchanged (nothing written).
4. **A free account:** the not-entitled page appears, and its POST mints no code.
5. **A tester:**
   - A POST with no `csrf`, or with a wrong `Origin`, gets 403.
   - A good POST gives a 302 to the Claude callback carrying `code`, `state` and `iss`.
   - The stored `code_hash` is the sha256 of the code, never the code itself.
6. **Token exchange:**
   - A bad verifier gets `invalid_grant`. A good one returns tokens with `no-store`.
   - Reusing the code gives `invalid_grant` and revokes the grant, so the access token now gets 401.
   - Tokens are stored hashed.
7. **`/mcp` authentication and protocol:**
   - With no token: 401 plus `resource_metadata`. A `cn_session` cookie alone also gets 401, and `x-admin-key` changes nothing.
   - `initialize`, `tools/list` and `ping` work. GET and DELETE get 405. A bad protocol-version header gets 400.
8. **`run_comp_report`:**
   - The stub is called once; the answer carries the disclaimer, `report_id`, `as_of`, comps with `source` and `source_url`, and the value.
   - A `search_cache` row, a recents row and a `mcp_calls` row (billed) are written.
   - A second call is served from the cache with no stub call. Two concurrent calls make one stub call.
   - A seeded `broker_comps` row of **another** user never appears.
   - The member's own vault comp is anonymized without the scope (proving `served`, not the cached copy, was shaped).
9. Lapsed Pro gives a tool error and no stub call. A trial with `DAILY_SEARCH_CAP=1` is refused on its second fresh search. `MCP_DAILY_SEARCHES=1` holds.
10. **`collateral_check` with sentinels 7654321 and 8765432:**
    - The verdict comes back.
    - `JSON.stringify` of every fake table, `analytics_events` and every body the stub received contains neither number.
    - A source scan finds no `args`, `loan` or `purchase` reaching `console.*` in the MCP block.
    - Alternatively, add an opt-in stderr/stdout capture to test/helpers/boot.js. Its `stderr` is captured internally only (boot.js:230-237).
11. `get_report` on a portfolio row seeded with `assumptions.debt` and `subject.noi` returns neither. Another user's `recent:` ref is not found.
12. `list_my_comps`: hidden without the scope; with it, only the member's own rows plus active-firm rows, minus the member's own shared rows.
13. Refresh rotation; replaying an old refresh token revokes the grant. A password reset revokes connector tokens. Account deletion cascades.
14. `bulk_value` creates a job; `BULK_DAILY_ADDRESSES` and the one-live-job rule hold.
15. No `Location` header and no SSE frame ever contains a `cnmcp_at_` or `cnmcp_rt_` string.

**Other suites:**
- test/google-auth-routes.test.js: the resume cookie is honoured only for `/oauth/authorize?…` and cleared on fail.
- test/routes.test.js and test/report-limit-run.test.js: unchanged and green across the `/api/comps` refactor, plus the order test.
- test/bulk-run.test.js: green across the `recentPayloadFor` and `startBulkJob` extractions.
- fake-supabase.js needs no new query shapes. The plan uses `eq`, `is.null`, `gte`, `in`, PATCH with `return=representation`, single-key `order` and `on_conflict`.

---

## 11. Docs

- **New /home/user/market-comp-puller/.claude/rules/mcp.md:**
  - Frontmatter `paths: ["mcp.js", "mcp-oauth.js", "mcp-consent-page.js", "test/mcp*.test.js"]`.
  - Contents: the flow, the allowlist, token rules, the tool list and the code each reaches, rule 6/7 notes, the spend caps, the env table, known gaps, and "measure claude.ai's timeout".
- **CLAUDE.md:**
  - Env-table rows (table header at CLAUDE.md:455) for the four variables.
  - A rules-table row (around CLAUDE.md:509-533): "`mcp.md` | the Claude connector: `/mcp`, OAuth (`/oauth/*`, `/.well-known/*`), migration 068, the tools, the spend caps | `mcp.js`, `mcp-oauth.js`, `mcp-consent-page.js`, `test/mcp*`".
  - The rule 6 amendment, the rule 1 sentence, and the rule 7 sentence if accepted.
- **billing.md:** `canUseConnector`, and that `/api/config` carries it for presentation only.
- **report-and-valuation.md:** the §7 texts, and flow 3m's "Not done" updated (the grade now reaches bulk rows and the connector through `valueFromReport`).
- **bulk.md:** `valueFromReport` returns `confidence`; `startBulkJob` has two callers.
- **accounts.md:** the Google door's `cn_oauth_resume`.
- **Privacy policy:** name the `cn_oauth_resume` cookie, and name Anthropic as a recipient when a member connects Claude.
- **migrations/APPLIED.md and verify.js:** as in §4.

---

## 12. Risks

1. **Refactoring the hottest route.** Mitigate with a byte-identical extraction, the existing route suites and a separate PR ahead of any MCP code.
2. **Long calls.** A search takes 40-70 s on Anthropic and claude.ai's tool timeout is unknown. The stream, the join, the "running" answer and the cache make a re-call free, but measure before launch.
3. **An agent as a spend amplifier.** Covered by `MCP_DAILY_SEARCHES`, the concurrency limit, the join, and trials counting toward `DAILY_SEARCH_CAP`.
4. **Private and firm data leaving for Anthropic** (§8).
5. **Terms and regulation.** The Terms say estimates must not be relied on for lending, and a bank is using this in underwriting. The disclaimer and instructions frame it as deciding whether to order an appraisal, never as an evaluation. Counsel should review the Terms and the consent copy.
6. **Consent phishing and confused deputy.** Answered by the exact redirect allowlist, the escaped `client_name`, the redirect host shown on the page, the `iss` parameter, and the framing block.
7. **DCR spam.** No per-IP limit is possible (shared egress). Answered by a global limiter, request-driven pruning, and codes that only ever reach Claude.
8. **Token theft at the client.** One-hour access tokens, refresh rotation with reuse detection, revocation in Settings, and revocation on password reset and take-back.
9. **Multiple instances.** `mcpTokenCache`, the join map and the rate limits live in memory per process, which is the same class `sessionCache` already accepts. Revocation lag is at most 60 s on another instance.
10. **Recent searches flooded.** An agent's reports push the member's own payloads out of the 10 kept (`server.js:2847-2848`).
11. **Bulk's figures, not the hero's.** Net lease, leases-only, Land per acre and curation differ from the page; v1 says so or returns no value.
12. **Prerendered tabs go stale.** `routeWarm` keys its pages on the cookie (`server.js:2011`–`20021`, i.e. 20011-20021), so a bearer-only write such as a recent does not drop a member's prerendered tabs. They can be stale until the member's next cookie-carrying write.
13. **The grade is null outside Industrial, Office and Retail, and whenever the building's own sale is weighed in.** Lenders on multifamily get no grade.

---

## 13. What makes parts harder than expected

1. **Sign-in can't resume through Google.** The callback always lands on `"/"` (`server.js:24546`), and `safeNext` allows only `/r/<id>` (`email-verify.js:125-128`). A new resume cookie and a privacy-policy line are needed.
2. **The `getSessionUser` narrowing is pinned by a source scan bounded by a comment** (test/routes.test.js:2886-2890). `narrowSessionUser` must live inside that span, and the test must learn its name.
3. **Every limiter in the app is per IP** (`server.js:1700-1709`). Claude's backend is one IP for everyone, so DCR, token and `/mcp` limits must key on the client or the user.
4. **/api/comps has no in-flight dedup.** A Claude retry or parallel call would bill twice, hence the join map. Archive-assisted reports are never cached (`server.js:12940-12957`), hence keeping finished results for 10 minutes.
5. **`vaultCompsForReport` and `orgCompsForReport` swallow errors into `[]`** (`server.js:23074-23078`). That is right for blending and wrong for a listing tool, so split a throwing core.
6. **`vaultReadPayload` is welded to `req`** and makes six extra reads (`server.js:22692-22767`). Extract only the query.
7. **`valueFromReport` is the bulk row's figure.** Net lease (cap rates), leases (rent), Land per acre, income-led reports and curation are browser-only. The confidence grade is wired nowhere but the hero (`index.html:9361`); its suppression is `anchored`, not the 0.5 lead.
8. **Badge labels and the recommended lookback live only in index.html** (`index.html:23165`, `index.html:6277`), so they need ⚠ mirrors with tests.
9. **`openSse`'s heartbeat is not valid MCP** (`server.js:13729`).
10. **`SHUTDOWN` tracks requests only** (`server.js:23604`). A search detached after a "running" answer is not drained on deploy. It is already paid for and lands in the cache, but prefer keeping the stream open.
11. **`saveBulkValuationToRecents` reads `valued.as_of`, which `valueFromReport` never returns** (`server.js:13558`). `generatedAt` is therefore always "now". Harmless, but the connector must set `as_of` explicitly.
12. **There is no confirm dialog.** The browser geocodes and confirms the address and type before billing. The connector has only `missingCity` and `parseAddressList`; a Census pre-check (rule 7's own door) is an option, though it misses rural addresses.
13. **Migrations are behind.** 066 has no row in APPLIED.md and 067 is unapplied; 068 joins that queue.

---

## 14. Sequencing

1. **No behaviour change, each its own PR green on today's tests:**
   - `narrowSessionUser`
   - the `/api/comps` core and `countsDailyCapFor`
   - `ownCompsQuery`, and the `orgCompRowsFor` split
   - `recentPayloadFor`, `startBulkJob`
   - `confidence` in `valueFromReport`, and `canUseConnector`
2. **The authorization server (with `MCP` still off):**
   - migration 068, mcp-oauth.js, the OAuth routes and the consent page
   - the Google resume, the `deleteSessionsForUser` revoke, and the Connected-apps routes and UI
3. **mcp.js and `/mcp`, in this order:**
   - `get_report` and `list_reports` (read only)
   - `run_comp_report`
   - `bulk_value`
   - `collateral_check`, once the owner signs off on rule 6
   - `list_my_comps`, once the owner decides on rule 7
4. **Launch:** docs, the privacy policy and a Terms review. Then a live connect from claude.ai with the owner's tester account under `MCP=on`, measuring the tool timeout and DCR versus client-ID-metadata behaviour as claude.ai does them that day.

### Critical Files for Implementation
- /home/user/market-comp-puller/server.js
- /home/user/market-comp-puller/entitlements.js
- /home/user/market-comp-puller/bulk.js
- /home/user/market-comp-puller/collateral-check.js
- /home/user/market-comp-puller/test/helpers/fake-supabase.js