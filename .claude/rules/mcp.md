---
paths:
  - "mcp.js"
  - "mcp-oauth.js"
  - "mcp-consent-page.js"
  - "migrations/068-mcp-connector.sql"
  - "test/mcp*.test.js"
---
# The Claude connector (`/mcp`)

> Built 2026-12-03 and **off** (`MCP` defaults to `off`; migration 068 has
> not been run). The owner's decision that day: an SBA lender's
> underwriters work in Claude, so a member should be able to add CompNinja
> to claude.ai as a custom connector and have Claude run and read their
> reports there. Plan: `docs/superpowers/plans/2026-12-03-mcp-connector.md`
> (the code is the truth where the two differ, and this file says where
> they do). Where an automated estimate may sit in a bank's underwriting:
> `docs/compliance/bank-valuation-rules.md` (a research note, not legal
> advice). Claude Code loads this file when it opens a file matching
> `paths` above; read it by hand before changing this area's code in
> `server.js`, which holds the routes and the I/O: search for `MCP_ON`,
> `userForBearer`, `handleMcpRoutes`, `mcpEndpoint` and the section
> comment "The connector's tools".

## What it is

A remote MCP server inside server.js. A member adds
`https://compninja.co/mcp` in Claude's connector settings (or a Claude
Enterprise owner adds it once for the organization), Claude signs in as
that member through an OAuth 2.1 authorization server that is also in
server.js, and then calls six tools. Each underwriter connects with their
own CompNinja login, so entitlements are per person: Pro, a tester, a
trial, or a firm seat.

Three pure modules hold the rules, each with its rules in its header:

- **`mcp-oauth.js`**: what a registration, an authorization request, a
  code and a token must prove; PKCE; the redirect allowlist; the consent
  form's csrf MAC; the metadata documents; `safeResumePath`.
- **`mcp-consent-page.js`**: the four standalone pages a member sees while
  connecting (sign in, "part of Pro", consent, error).
- **`mcp.js`**: JSON-RPC, protocol versions, the tool list and schemas,
  the instructions Claude reads, the envelope every answer rides in, and
  the shapes a report, a comp, a collateral check and a bulk run leave in.

server.js owns the tables (migration 068), the routes, the search and the
ledger.

## The flow

Every path below exists only with `MCP=on`; off, each falls through to
today's 404. The routes sit in the request handler after the security
headers, `SHUTDOWN.track`, `routeWarm` and `bindRequestListeners`, so every
answer carries the headers, a deploy waits for it, and the consent POST (a
cookie-carrying write) drops the member's prerendered tabs like any other.

1. **Discovery.** Claude POSTs to `/mcp` with no token and gets a 401 with
   `WWW-Authenticate: Bearer resource_metadata="<SITE_URL>/.well-known/oauth-protected-resource/mcp"`
   (plus `error="invalid_token"` when a token was presented).
   `GET /.well-known/oauth-protected-resource` (and `/mcp` under it) is RFC
   9728; `GET /.well-known/oauth-authorization-server` is RFC 8414. These
   two documents are the only answers here with open CORS: GET only, no
   credentials.
2. **Dynamic client registration** (`POST /oauth/register`, RFC 7591).
   Anybody may register. Every `redirect_uri` must be on the allowlist (next
   section). A public client gets no secret; a `client_secret_*` client gets
   one, returned once and stored as its hash. `client_name` is the
   registrant's own words, cleaned, capped at 100 and only ever shown
   escaped. Registrations nobody used within a day are pruned on a later
   registration (at most every ten minutes per process, never on a timer:
   rule 12).
3. **Authorize** (`GET /oauth/authorize`). A bad client or redirect is an
   error page and **never a redirect** (RFC 6749 §4.1.2.1); any other bad
   parameter goes back to Claude with `error`, `state` and `iss`. PKCE is
   S256 only (`plain` and a missing method are refused). `resource`, when
   given, must be `MCP_RESOURCE` (`SITE_URL + "/mcp"`). Then:
   - signed out: the sign-in page (an inline password form that POSTs
     `/api/account/login` and reloads, and "Continue with Google", which
     comes back here through `cn_oauth_resume`; see Accounts below);
   - signed in without `canUseConnector`: "Connecting Claude is part of
     Pro", with a Cancel that sends `access_denied` (and a line about
     confirming the email when the account is unconfirmed, since a firm seat
     counts only once it is);
   - entitled: the consent page, naming the client (escaped) and the host
     it returns to, listing what Claude may do, with the unticked
     `private_comps` box.

   **This GET writes nothing** (rule 15): a prerender, a link scanner or a
   refresh can never mint a code. The page is standalone (no marketShell,
   no rail, no instant-nav script), `no-store`, `noindex`, never a rail tab.
4. **Consent** (`POST /oauth/authorize`, the only place a code is minted):
   the Origin (or Referer) must be the site's own; the session must exist;
   `oauthconsent:<user>` limits attempts; the csrf field must be the HMAC
   minted for THIS session's token hash, client, redirect and challenge,
   within 15 minutes; every parameter is validated again; Cancel sends
   `access_denied`; `canUseConnector` is read afresh. Then the client is
   stamped used (first, so the day-old prune cannot cascade away a consent
   just given), an `mcp_grants` row is written (scope `reports`, or
   `reports private_comps` when the box was ticked, 90 days), and a code is
   minted, stored as its hash (10 minutes) and sent in a 302 to Claude's
   callback with `code`, `state` and `iss`. The CSP needs nothing new
   (`frame-ancestors 'self'` already blocks framing). **Do not add
   `form-action 'self'`**: Chrome applies it to the redirect after a form
   POST, which would block the 302 to claude.ai.
5. **Token** (`POST /oauth/token`). `authorization_code`: the code is spent
   by one atomic `PATCH ... used_at=is.null` with `return=representation`;
   then client, exact redirect, expiry, PKCE verifier and resource are
   checked. A failed check still spends the code and revokes its grant (a
   consent holding nothing should not sit in Connected apps). A code
   presented a second time revokes its grant and every token on it.
   `refresh_token`: rotated atomically; a narrower scope may be asked for,
   never a wider one. Answers carry `no-store` and `pragma: no-cache`.
6. **`/mcp`**: stateless Streamable HTTP, JSON-RPC 2.0 over POST; no
   `Mcp-Session-Id`, so a deploy or a second instance loses nothing.

`POST /oauth/revoke` (RFC 7009) withdraws the whole consent for either
token, and answers 200 whether or not the token was ours, so it tells
nobody which strings are live. A client may only withdraw its own consents.

### The redirect allowlist

`REDIRECT_URIS` is exactly `https://claude.ai/api/mcp/auth_callback` and
`https://claude.com/api/mcp/auth_callback`, compared with `===`: no prefix
match, no case folding, no added slash, query or fragment, and a
registration with one foreign redirect among good ones is refused whole.
**That is what makes open registration safe.** Anybody can register a
client, but whatever they register can only ever have a code delivered to
Claude, and the code is useless without the PKCE verifier. With the escaped
client name, the return host shown on the consent page, the `iss`
parameter and the framing block, it is also the answer to consent phishing.
Widening the allowlist (a second MCP client, a test callback) is a security
decision, not a config change.

### Limits are per client or per member, never per IP

Every Claude user arrives from Anthropic's same few addresses, so a per-IP
limit would be a per-Anthropic one. Registration has one site-wide limiter
(`oauthreg`, 200 per 15 minutes); authorize is per client id
(`oauthauthz:`), consent per member (`oauthconsent:`), token and revoke per
client id (`oauthtok:`, `oauthrev:`), `/mcp` per member (`mcp:<user>`,
240 a minute), and `bulk_value` per member (`mcpbulk:`, 5 per 10 minutes).
All live in memory per process, like every limiter here.

## Tokens

- **Opaque, random, prefixed, stored only as sha256 hashes**: access
  `cnmcp_at_`, refresh `cnmcp_rt_`, code `cnmcp_c_`, client secret
  `cnmcp_cs_` (32 random bytes each, base64url). The prefixes are for secret
  scanners and log greps. Client ids (`cnmcp_client_`) are public names.
  `looksLike` refuses anything not of our shape before a database read.
- **Never in a URL or a cookie.** A token is read only from
  `Authorization: Bearer` (`MCPOAUTH.bearerFrom`) and written only in
  `/oauth/token`'s JSON body. The one secret that rides a URL is the
  authorization code, because RFC 6749 leaves no other way: single use, ten
  minutes, bound to PKCE. `/mcp` reads **no cookie at all**: with
  `cn_session` honoured, any web page could post tool calls riding a
  member's cookie. Nor `x-admin-key` or the admin cookie (rule 1).
- **Lifetimes**: access 1 hour, refresh 30 days, a grant 90 days from
  consent (then the member consents again); neither token outlives its
  grant.
- **Rotation and reuse.** Each refresh issues a new pair and marks the old
  refresh token `rotated_at`. A rotated token presented again means one of
  its two holders is not Claude, so the grant and every token on it are
  revoked. Refresh does NOT re-check Pro: a lapse refuses tool calls, and
  the connection survives a resubscribe.
- **Revoked on a password reset and the Google take-back.**
  `deleteSessionsForUser` calls `revokeMcpGrantsForUser`, which revokes
  every grant and token the account has, whether or not `MCP` is on (so a
  rollback and a later re-launch cannot revive a token issued before the
  reset), never throws (it rides on a reset that must not fail), and stays
  silent when 068 has not run. Account deletion revokes by cascade
  (`user_id ... on delete cascade`).
- **`userForBearer(req)`** is the token's sign-in: Bearer only, a 60 s
  in-process cache (`mcpTokenCache`, sessionCache's shape and its trade:
  another instance may honour a revoked token for up to a minute; a
  revocation here clears this process's copy), then token, grant, expiry,
  matching user and `resource` checks, then `findUserById` (whole rows,
  rule 16) and `narrowSessionUser`, the very object a session gets, so
  `email_verified` rides along and a firm seat found by address is
  recognized only once proven. It stamps `REQUEST_CONTEXT.userId` as
  `getSessionUser` does. A database error throws rather than answering
  401, which would send Claude through the whole sign-in again.
- **Connected apps API**: `GET /api/account/connections` (the account's
  live consents: id, client name, whether `private_comps` was granted,
  connected, last used, expires; never a client id, hash or token) and
  `DELETE /api/account/connections?id=` (revokes that grant and its
  tokens). Session-authenticated, scoped by `user_id` (an id that is not
  yours matches nothing: 404, no existence oracle), served whether or not
  `MCP` is on so rolling back never strands a consent its member cannot
  withdraw, DB only. **There is no Settings UI for it yet** (Known gaps).

## The protocol (`/mcp`)

- **Origin**: absent is allowed (Anthropic's servers calling ours); present,
  it must be `https://claude.ai`, `https://claude.com` or the site's own
  origin, else 403 (the spec's DNS-rebinding rule).
- **Methods**: `initialize` (`capabilities.tools.listChanged: false`,
  `serverInfo` `compninja`, and `INSTRUCTIONS`), `ping`, `tools/list`,
  `tools/call`. A notification (`initialized`, `cancelled`, anything else)
  or a reply to a request is 202 with no body. `GET` and `DELETE` are 405
  (after the bearer check). Body cap 64 KB.
- **Versions**: `2025-11-25`, `2025-06-18`, `2025-03-26`. `initialize`
  echoes a supported version, else answers the newest. On later requests
  an absent `MCP-Protocol-Version` is `2025-03-26` (the spec's rule) and an
  unknown one is a 400.
- **Errors**: bad JSON -32700, a batch (an array) or a null id -32600, an
  unknown method -32601, an unknown tool, a tool this grant does not see,
  or arguments that fail the tool's own `inputSchema` -32602
  (`MCP.checkArgs` reads the schema rather than restating it). **A
  business refusal** (not Pro, a limit, not found, confirm your email) is a
  tool result with `isError: true` and one plain sentence, never a JSON-RPC
  error, so Claude can tell the member what happened.
- **`notifications/cancelled` is ignored**: a paid search finishes into the
  cache, /api/comps' own stance.
- **The run stream.** `run_comp_report` streams only when the client both
  accepts `text/event-stream` and sent `params._meta.progressToken`
  (`MCP.wantsStream`); everything else is plain JSON. openSse's headers and
  its 2 KB preamble, but the heartbeat is an SSE comment (`: keepalive`,
  every 15 s), not openSse's `event: ping`, which is not a JSON-RPC message.
  Every frame is `event: message`. `notifications/progress` carries elapsed
  seconds (only ever rising), a total from the measured search pace
  (`searchPaceNow`, pushed past the elapsed time when a search runs long)
  and a message with a phase and counts only, never a comp, a price, an
  address or a query (`MCP.trackProgress` keeps nothing else).

## The tools and the code each reaches

`tools/call` re-reads the plan on **every** call
(`getEntitlements(user, reportId, false)`; the report id for
`run_comp_report`, null otherwise), never as an admin and never from a
cookie, so a lapsed member's Claude stops at once with one sentence and
nothing searched or read. `toolsFor` decides what a grant sees:
`list_my_comps` only with the `private_comps` scope AND `canUseVault`;
`collateral_check` only while `MCP_COLLATERAL` is on. A hidden tool is
answered exactly like an unknown one.

| Tool | Billed? | What it reaches |
|---|---|---|
| `run_comp_report` | yes, unless cached | `VALUATION.missingCity` (the form's rule) and the provider key first, nothing billed; `normalizeReportInput` with the page's defaults (`MCP.DEFAULT_LOOKBACK[type]`, 12 comps) so a report from Claude and one from the page share a cache entry; the join map; `runCompReport` (the core of `/api/comps`: the viewer's vault and firm rows, the free allowance, `runCompSearch`, `finishReportForViewer`); `saveRecentSearch(recentPayloadFor(...))`; `BULK.valueFromReport(served, ...)` with the options `runBulkItem` passes; `MCP.egressReport`; `MCP.shapeReport` |
| `get_report` | no | `recent:` `getRecentItem`, `property:` `getPortfolioItem` (both by the caller's user id), `share:` `getShareRecord` re-read on every call and decided by `SHAREACCESS.canReadShare` (`activeOrgIdsFor` for a firm share; the view is not stamped), `bulk:` `reapStalledBulkJob(getBulkJob)`, `listBulkItems`, `bulkItemRow`, `bulkProgressFor`. Every stored payload passes `sharedPayloadForReader` first, then `BULK.valueFromReport` with the saved report's own inputs (`meta.subject.sizeMin`, `priceMin`, `note`, `addressTyped`, `curation.ownSaleOff`). Never reads `search_cache` |
| `list_reports` | no | `listRecents`, `listPortfolio`, `listSharesForViewer` (`provenEmail`-gated, rule 16), `listSharesForOwner`, `listBulkJobs`; a source that fails is named in `unavailable`, never an error |
| `list_my_comps` | no | `canonicalMarket`, `ownCompsQuery` (`broker_comps` by `user_id`, never `org_comps`), `attachPropertyCoords(..., {backfill: false})`, `BFACTS.applyFacts`, `VAULTAPI.toApiComps`, then `MCP.pickCompFields` (an allowlist: no notes, no plumbing, no coordinates). A failed read is an error, never "you have no comps" |
| `collateral_check` | no | `get_report`'s resolver (`mcpOpenStored`), then `COLLATERAL.summarize` and `describe` over that report's own range, `MCP.shapeCollateral`. Refused for a bulk ref, a leases-only report, a net lease and a report with no dollar value |
| `bulk_value` | yes, per row | `ent.canBulkValue`, then `startBulkJob` (the `/bulk` route's own start: `parseAddressList` with the plan's ceiling, one live run, `BULK_DAILY_ADDRESSES`, the provider key, `runBulkJob`), with `MCP.DEFAULT_LOOKBACK`; answers `bulk:<id>`, the refused lines and an estimate from `BULK_CONCURRENCY` and `typicalSearchMs` |

Rules for `run_comp_report`:

- **The value comes from `served`, never from `searched.report`** (rule 2),
  and goes through `valueWithOwnSale` (rule 17). `shapeReport` never
  computes a value; it words `valueFromReport`'s. `value.basis` is `comps`,
  `comps_and_own_sale` or `own_sale`; `comps_only` rides beside a figure the
  building's own sale is weighed into; `confidence` is null whenever that
  sale is weighed in, at ANY weight (the hero's `led` rule), and outside
  Industrial, Office and Retail.
- **No dollar value** for a leases-only search (`value_reason:
  leases_only`), a net lease (`net_lease_needs_noi`, with the comps' cap-rate
  band instead: flow 3i's $/SF valued a leased pad at about 30% of its
  price, and the NOI never leaves the browser), no priced sale comps
  (`no_sale_comps`) or no size (`no_size`, with the $/SF band).
- **The join.** `mcpReportJobs` holds one search per `user | lowercased
  address | type | months | focus | size | note | details`, registered
  before anything is awaited, so a second identical call (a Claude retry, a
  parallel call) joins it instead of buying a second search. A finished
  search is kept ten minutes, because an archive-assisted report is
  deliberately not cached and a re-call would otherwise bill again. A failed
  one is dropped at once.
- **The wait.** A call waits `MCP_REPORT_WAIT_SECONDS` (100), then answers
  `status: "running"` with "call again with the same inputs; it joins the
  search in progress at no extra cost". The search goes on and lands in the
  cache and the join map.
- **A recent per report**, filed as a page search is (`recentPayloadFor`,
  `verifiedKey: ""`), so `ref: recent:<id>` and `open_url`
  (`/?recent=<id>`) reopen it on compninja.co. Opening the link needs the
  member's sign-in; it is not a token.

## Entitlement

`canUseConnector` in entitlements.js, beside `canBulkValue` in every
branch: admin true; `PRO_ENABLED` off **false** (bulk's reason: every report
Claude runs is billed, and a dark deployment must not hand that out); tester
true; trial true; subscription `pro`, so a firm seat carries it through
`getEntitlements`' fallback. Not reachable through a one-report unlock
(`reportUnlocked`: the connector runs reports on any address) or a
`vault_beta` grant (`broker`: the vault and none of Pro's searches). It is
asked at the consent GET, again at the consent POST, and on every tool call;
never at refresh. Because `/mcp` passes `admin = false`, the team's comped
Pro does not reach it: the owner connects with a tester account.
`/api/config` carries `canUseConnector` and `mcp: MCP_ON` for presentation
only (billing.md).

## Spend caps

An agent in a loop is the one caller that can spend without a person
watching (bulk's spend-amplifier problem), so on top of the site's own:

- **`MCP_DAILY_SEARCHES`** (40): billed `run_comp_report` searches one member
  may START through Claude per UTC day. Counted from the member's billed
  `mcp_calls` rows today plus their searches still running, and refused only
  at the billed start (`onBilledStart`), so a report CompNinja already holds
  stays free past the cap. Fails OPEN on a read error (the bulk ceiling's
  rule); the concurrency limit still bounds a failure.
- **Three `run_comp_report` searches at once per member**
  (`MCP_JOBS_PER_MEMBER`, `BULK_CONCURRENCY`'s number).
- **`DAILY_SEARCH_CAP`** holds as on the page (`countsDailyCapFor`): Pro is
  exempt, a trial is not.
- **The free allowance** (`ENT.canRunReport`) is inside `runCompReport` and
  never bites while the connector is Pro-only; it would hold if it opened
  wider.
- **`bulk_value`** is billed by the bulk worker and counted by
  `BULK_DAILY_ADDRESSES` and one live run per member, not by
  `MCP_DAILY_SEARCHES`.

## Private comps

**Off by default.** A grant is `reports` unless the member ticks "Also let
Claude read your own comps. They would leave CompNinja for Anthropic, the
company that makes Claude." on the consent page (it ships unticked), which
adds `private_comps`. The scope counts only while the account also has
`canUseVault`.

- **Without the scope**, `MCP.egressReport` turns every private comp into an
  anonymized basis row (`BLEND.anonymizePrivateComps`, the invited share's
  treatment) **after** the value is computed: the figure is the one on the
  member's own screen, the comps listed carry no private address, and
  `private: { count, included }` says how many were counted and not listed.
  `list_my_comps` is not offered.
- **With it**, the member's OWN comps leave identified (in a report, and
  through `list_my_comps`). In a share, only when the share is the member's
  own.
- **A firm's comps never leave identified in v1, whatever the scope.** A
  colleague who shared a deal into the firm agreed to the firm seeing it,
  not an AI vendor, and nothing records a firm's or a colleague's say. A
  firm-level setting would be the door; until one exists, a comp with
  `firm` set is anonymized and `list_my_comps` never reads `org_comps`.
  (The plan offered firm comps under the scope; the build took the
  plan's own lean.)
- **How it travels**: in a tool result, the body of a POST answer to
  Anthropic's servers, never in a URL. `open_url` carries ids only. This is
  never-break rule 7's third door, opened by the member's own tick.

## The collateral tool and rule 6

`collateral_check` is **the one server door for a loan figure** (never-break
rule 6). Everywhere else a loan, a purchase price and an LTV limit stay in the
browser; here the member's own assistant sends them in that one call, and
the server reads them into `COLLATERAL.summarize` in memory against the
range of the CompNinja report `report_ref` names, answers with `describe`'s
own sentences, and drops them. They are never stored, logged, cached, put in
an analytics event or the `mcp_calls` ledger (its row is the tool's name and
the report id), sent to the search model or written to a report, and no
other tool accepts them. Why the server and not Claude's own arithmetic: the
verdict and its sentences belong to one tested module with three callers
already (the report card, the lender page, `/comps`' loan check), and a
fourth, unpinned voice telling a bank "Covered" would skip the
lesser-of-price and `priceBinds` rules. The member's assistant already holds
the figures by the member's choice, so the server adds no new party.

- **The range is always the report's own**: the tool takes no value, so it
  quotes the hero's figures (`heroRound` of `valueFromReport`'s Low, Likely
  and High), never a fourth. When the building's own sale is weighed in, a
  second read against the comps alone rides beside it, as the card does.
- **Every stored report the connector serves** (a recent, a portfolio row, a
  share) goes out through `sharedPayloadForReader`, so a stored NOI or loan
  never leaves through `get_report` or this tool.
- **`MCP_COLLATERAL=off`** hides and refuses the tool without a deploy. Then
  `get_report` still gives Low, Likely and High and rule 6 needs no
  exception.
- Its words are "a pre-screen against an automated estimate, not an
  appraisal and not a bank evaluation" (`MCP.PRESCREEN`), for deciding
  whether to order an appraisal, never in place of one.
- `test/mcp-tools-run.test.js` sends sentinel figures and finds them in no
  stand-in table and nowhere on the server's stderr, and its last test scans
  the tools' section of server.js (from the comment `// The connector's
  tools (2026-12-03` to `const MCP_TOOL_HANDLERS`) for a `console` line
  naming an argument. Keep both markers if you move that code.

## The disclaimer envelope

Every tool result, refusals included, leaves through
`MCP.finishToolResult`: `disclaimer` ("Automated estimate by CompNinja from
public records, listings, news and any of your own comps shown. It is not
an appraisal and not a bank evaluation, and must not be relied on in place
of one."), `report_id` (`reportIdFor`, a hash, never the address), `as_of`
(the valuation date; a stored report's `meta.generatedAt`), `ref` and
`open_url`. The text content is a two-to-four line summary with the
disclaimer appended, then the whole structured result as JSON, and
`structuredContent` matches the tool's `outputSchema`, every one of which
requires `disclaimer`, `report_id` and `as_of`.

The `INSTRUCTIONS` Claude reads at `initialize` tell it to quote the
disclaimer with any figure, to call a comp verified only when its `source`
reads "Verified" (badges come only from the server's stamp, rule 8; an
unknown source is "Estimate"), never to present an own-sale-led value as a
track record (rule 17), to prefer `list_reports` and `get_report` over a new
billed search, and that CompNinja connects people with brokers and is not a
broker or an appraiser. No copy in mcp.js says "accuracy", "Workspace",
"Vault" or "Watchlist" (`test/mcp.test.js` scans for them).

## ⚠ mirrors of index.html

mcp.js cannot read the page, so three things are copied and marked ⚠ on both
sides; `test/mcp.test.js` reads index.html and holds each pair together:

- `SOURCE_LABELS` / `SOURCE_TIERS`' labels (a comp's badge in words);
- `DEFAULT_LOOKBACK` / `RECOMMENDED_LOOKBACK` (the window a report runs at
  when Claude names none, which is also what makes the cache key the
  page's);
- `CONFIDENCE_TAGS` and `confidenceSentence` / the hero's own.

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `MCP` | `off` | `on` serves `/mcp`, `/oauth/*` and the two `/.well-known/oauth-*` documents; `off` is the rollback (today's 404). An unknown value exits at boot. Needs a database and migration 068: without either the routes answer 503 `not_ready`, never a file (rule 4). The boot banner says which state it is in. |
| `MCP_COLLATERAL` | `on` | offers `collateral_check`; `off` hides it from `tools/list` and refuses a call to it (the rule 6 lever). Unknown values exit at boot. |
| `MCP_REPORT_WAIT_SECONDS` | 100 | how long one `run_comp_report` call waits on a search before answering `running` (1 to 600). Must stay under Claude's own tool timeout, which is not yet measured. |
| `MCP_DAILY_SEARCHES` | 40 | billed searches one member may start through Claude per UTC day (1 to 100000). |

A second banner line reports the three dials when `MCP` is on. The tests
need no redirect override: they read each `Location` header and never
follow it to claude.ai.

## Migration 068

`068-mcp-connector.sql`: five new tables, every secret a sha256 hash, row
level security on all five, purely additive and idempotent.
`mcp_clients` (registrations), `mcp_grants` (one per consent, 90 days),
`mcp_codes` (one-time codes, 10 minutes), `mcp_tokens` (access and refresh,
with `rotated_at` and `revoked_at`) and `mcp_calls` (the ledger). Account
deletion cascades through `user_id`; a pruned client cascades to its grants,
and a grant to its codes and tokens. `verify.js` names all five tables;
`APPLIED.md` says NOT YET APPLIED.

**Deploy order is soft but one-way**: run 068, then set `MCP=on`. With the
connector off, nothing reads these tables but a password reset's revoke,
which is silent without them. With `MCP=on` before 068, every connector
route and the Connected apps API answer 503 `not_ready`.

## Analytics and the ledger

- **`mcp_calls`**, one row per tool call: `user_id`, `grant_id`, `tool`,
  `report_id` (a hash), `billed` (the call bought a search:
  `runCompSearch`'s `kind === "fresh"`, true even if a failure followed),
  `ok`, `created_at`. **Never an argument.** A `run_comp_report` that starts
  a search writes its row when the search ends, awaited before the job
  counts as done so the next daily count sees it; a call that joined one
  writes its own unbilled row. `MCP_DAILY_SEARCHES` reads it. A failed
  ledger write is logged and never fails an answer.
- **`mcp_tool`** analytics event per call: `source` is the tool's name,
  `plan`, and where the tool has them `prop_type`, `market` (city and state)
  and `cached` (a joined or cached report, and every `get_report`). Nothing
  else: logEvent has no slot for a figure.
- A report filed by the connector also logs `recent_add` with `source:
  "mcp"`, and a failed search `search_failed` as on the page.

## Known gaps, and what to measure at launch

- **Claude's tool timeout is not measured.** A search takes about a minute,
  and `MCP_REPORT_WAIT_SECONDS` (100) must sit under whatever claude.ai
  allows. Measure it on the first live connect (the owner's tester account,
  `MCP=on`), with whether claude.ai sends a progress token and accepts the
  stream, whether it registers by DCR or by a client ID metadata document,
  and whether it sends an `Origin`.
- **The join map, the job count and every limiter are per process**, like
  `sessionCache`. On two instances, two identical calls can buy two
  searches, the three-at-a-time limit doubles, and a revoked token can live
  a minute on the other instance.
- **Recent searches fill up.** Every connector report is a recent, and only
  the newest 10 keep their report (`RECENTS_PAYLOAD_MAX`), so an agent's
  run of reports pushes the member's own page searches out of `get_report`'s
  reach (it says so and points to `run_comp_report`, which re-serves a
  cached search free).
- **Shutdown does not wait for a detached search.** `SHUTDOWN.track` counts
  requests. A search that outlived its call (after a `running` answer) is
  cut off by a deploy; it was already paid for and is lost unless it had
  reached the cache.
- **Prerendered tabs can go stale.** `routeWarm` keys on the session
  cookie, so a bearer-only write (a recent filed from Claude) does not drop
  the member's prerendered tabs; they show it after the member's next
  cookie-carrying write or page build.
- **Leases-only gets no value**, only its lease comps (a rent range through
  `MARKETSNAP.rentFromComps` is the small next step), and a net lease gets a
  cap-rate band and no dollars.
- **`get_report` does not apply the member's curation.** Comps they excluded
  or added on the page are not applied (that needs index.html's comp-key
  function, which would be another ⚠ pair); the answer says how many edits
  there were and that the figures are as searched. The page's per-acre,
  per-unit and income-led heroes are page-only too: the connector gives a
  bulk row's figure (`valueFromReport`).
- **`shared_with_me` reads an embedded join**
  (`report_viewers?...&select=...,shared_reports(...)`), and expects
  `shared_reports` to come back as one object. The stand-in database
  answers it; confirm against the real PostgREST before launch. Both share
  lists also pull each share's whole payload (up to 200) just to name its
  address.
- **No Settings "Connected apps" UI yet.** The API exists
  (`/api/account/connections`) and `/api/config` carries `mcp`, but nothing
  in index.html draws it. Until it does, the consent page says to disconnect
  by removing CompNinja from Claude's connectors (which stops the calls but
  leaves our grant to expire) or by a password reset (which revokes it).
  Build it, and change that line, soon after `MCP=on`.
- **No street-address check beyond `missingCity`.** The plan's
  `BULK.parseAddressList(address, {max: 1})` refusals (a range, a place, an
  aggregate) were not wired into `run_comp_report`, and there is no confirm
  step like the page's geocode, so a typo is a billed search.
- **`market_snapshot` is not built** (nor `appraisal_check` or
  `comps_nearby`): plan §6.7. `market_snapshot` is the best first follow-up
  (public, free, no search).
- **Terms and counsel.** The Terms say estimates must not be relied on for
  lending, and this is for a lender. The disclaimer and instructions frame
  it as deciding whether to order an appraisal; counsel should read the
  Terms and the consent copy before launch.

## Tests

- `test/mcp-oauth.test.js`: PKCE (the RFC 7636 vector), the allowlist's
  every bend, registration and authorize validation, scopes,
  `safeResumePath`, the consent MAC, origins, secrets, metadata, and the
  consent pages' escaping and unticked box.
- `test/mcp.test.js`: JSON-RPC and versions, every tool's schemas and the
  envelope, sources and badges, the ⚠ mirrors against index.html, the
  confidence rule, leases and net lease, egress, the stream's frames, and
  the no-accuracy copy scan.
- `test/mcp-run.test.js`: the authorization server on a real server.js and
  the stand-in database: off is 404, no database is 503, registration,
  sign-in and consent write nothing until Allow, codes and tokens stored
  hashed, reuse revokes, refresh rotation and replay, revocation, Connected
  apps, a password reset revokes, and no token in any Location or body but
  the token endpoint's.
- `test/mcp-tools-run.test.js`: the six tools against a stub provider: the
  refusals, one search shared by concurrent calls, SSE progress, the
  privacy wall between two brokers, share access and revocation, the loan
  figures stored and logged nowhere, the caps, and no token in an answer.
- Also `test/entitlements.test.js` and `test/pro-trial-run.test.js`
  (`canUseConnector`), `test/google-auth-routes.test.js` (the resume
  cookie), `test/bulk*.test.js` (`startBulkJob`, `confidence`).
