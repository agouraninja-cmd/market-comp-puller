// The Claude connector's authorization server, actually running: a real
// server.js against the stand-in database, walked through discovery,
// registration, sign-in, consent, the code exchange, refresh, revocation and
// the 401 /mcp answers. The tools themselves are mcp-tools-run.test.js's.
//
// WHY THIS EXISTS. mcp-oauth.test.js proves the rules; what it cannot prove is
// the wiring, and the wiring is where an authorization server goes wrong: a
// GET that writes, a code that is stored raw, a reused code that leaves its
// tokens alive, a cookie or an admin key that opens /mcp, a password reset
// that forgets Claude. Nothing here reaches Claude: every Location is read
// off the response and never followed.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const shared = require("./helpers/boot");
const fake = require("./helpers/fake-supabase");
const M = require("../mcp-oauth.js");

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const YEAR_OUT = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
const DAY_AGO = (n) => new Date(Date.now() - n * 24 * 3600 * 1000).toISOString();
const SITE = "https://compninja.co";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const SERVICE_KEY = "service-key";
const ADMIN_KEY = "admin-key-for-the-suite";

const TESTER = { id: "11111111-1111-4111-8111-111111111111", email: "tester@lender.example", name: "Tess", pro_tester: true, created_at: DAY_AGO(400) };
const FREE = { id: "22222222-2222-4222-8222-222222222222", email: "free@lender.example", name: "Fran", pro_tester: false, created_at: DAY_AGO(400) };
const RESET = { id: "33333333-3333-4333-8333-333333333333", email: "reset@lender.example", name: "Rae", pro_tester: true, created_at: DAY_AGO(400) };
const OLD_UNUSED = "cnmcp_client_OLDUNUSEDOLDUNUSED0000";
const OLD_USED = "cnmcp_client_OLDUSEDOLDUSEDOLDUS00";

const cookieFor = (u) => `cn_session=tok-${u.id}`;

function pkce() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

// Every answer the suite reads goes through here, so the last test can say
// that no Location and no body but the token endpoint's ever held a token.
function recorder(base) {
  const seen = [];
  async function call(path, init = {}) {
    const r = await fetch(base + path, { redirect: "manual", ...init });
    const text = await r.text();
    seen.push({ path, method: init.method || "GET", status: r.status, location: r.headers.get("location") || "", text });
    return { r, status: r.status, text, headers: r.headers, json: () => JSON.parse(text) };
  }
  return { call, seen };
}

async function bootMcp(env) {
  const tables = {
    users: [TESTER, FREE, RESET].map((u) => ({ ...u, vault_beta: false, email_verified_at: DAY_AGO(300) })),
    sessions: [TESTER, FREE, RESET].map((u) => ({ token_hash: sha256("tok-" + u.id), user_id: u.id, expires_at: YEAR_OUT })),
    password_resets: [{ token_hash: sha256("reset-link-token"), user_id: RESET.id, expires_at: YEAR_OUT, used: false }],
    // Two registrations from two days ago: one nobody used (pruned by the
    // next registration) and one a member consented to (kept).
    mcp_clients: [
      { client_id: OLD_UNUSED, secret_hash: null, auth_method: "none", client_name: "stale", redirect_uris: [CLAUDE], created_at: DAY_AGO(2), last_used_at: null },
      { client_id: OLD_USED, secret_hash: null, auth_method: "none", client_name: "kept", redirect_uris: [CLAUDE], created_at: DAY_AGO(2), last_used_at: DAY_AGO(1) },
    ],
    mcp_grants: [], mcp_codes: [], mcp_tokens: [], mcp_calls: [],
    subscriptions: [], analytics_events: [],
  };
  const db = await fake.start({ tables });
  const srv = await shared.boot({
    ACCOUNT_WALL: "off",
    PRO_ENABLED: "on",
    SUPABASE_URL: db.url,
    SUPABASE_SERVICE_KEY: SERVICE_KEY,
    SITE_URL: SITE,
    ADMIN_KEY,
    MCP: "on",
    ...(env || {}),
  });
  return { db, srv, tables, stop: async () => { srv.stop(); await db.stop(); } };
}

const formBody = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null)).toString();

test("MCP unset: every connector path is today's 404", async (t) => {
  const srv = await shared.boot({});
  t.after(() => srv.stop());
  const paths = [
    "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/authorize?client_id=x",
    "/oauth/token", "/oauth/revoke", "/mcp",
  ];
  for (const p of paths) {
    for (const method of ["GET", "POST"]) {
      const r = await fetch(srv.base + p, { method, redirect: "manual", body: method === "POST" ? "{}" : undefined });
      assert.equal(r.status, 404, `${method} ${p}`);
      await r.arrayBuffer();
    }
  }
  const cfg = await (await fetch(srv.base + "/api/config")).json();
  assert.equal(cfg.mcp, false, "/api/config says the connector is off");
});

test("MCP=on with no database: 503 not_ready, never a file", async (t) => {
  const srv = await shared.boot({ MCP: "on" });
  t.after(() => srv.stop());
  for (const p of ["/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token", "/mcp"]) {
    const r = await fetch(srv.base + p, { method: p === "/.well-known/oauth-authorization-server" ? "GET" : "POST", body: p.startsWith("/.well") ? undefined : "{}" });
    assert.equal(r.status, 503, p);
    assert.equal((await r.json()).code, "not_ready", p);
  }
  const page = await fetch(srv.base + "/oauth/authorize?client_id=x");
  assert.equal(page.status, 503);
  assert.match(await page.text(), /not switched on yet/);
});

test("an unknown MCP value refuses to boot", async () => {
  await assert.rejects(shared.boot({ MCP: "yes" }), /exited early/);
});

test("the authorization server, end to end", async (t) => {
  const ctx = await bootMcp();
  t.after(() => ctx.stop());
  const { db, srv, tables } = ctx;
  const { call, seen } = recorder(srv.base);

  // --- discovery ------------------------------------------------------------
  await t.test("both protected-resource paths and the server document answer", async () => {
    for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const r = await call(p);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get("access-control-allow-origin"), "*");
      assert.deepEqual(r.json(), M.protectedResourceMetadata(SITE));
    }
    const as = await call("/.well-known/oauth-authorization-server");
    assert.equal(as.status, 200);
    assert.equal(as.json().issuer, SITE);
    assert.equal(as.json().registration_endpoint, SITE + "/oauth/register");
    assert.deepEqual(as.json().code_challenge_methods_supported, ["S256"]);
    const cfg = await (await fetch(srv.base + "/api/config")).json();
    assert.equal(cfg.mcp, true);
  });

  // --- registration -----------------------------------------------------------
  let clientId = "";
  await t.test("registration refuses a foreign redirect and stores nothing", async () => {
    const before = tables.mcp_clients.length;
    for (const uri of ["https://evil.example/cb", "https://claude.ai.evil.com/api/mcp/auth_callback", CLAUDE + "/"]) {
      const r = await call("/oauth/register", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [uri], token_endpoint_auth_method: "none" }),
      });
      assert.equal(r.status, 400, uri);
      assert.equal(r.json().error, "invalid_redirect_uri");
    }
    assert.equal(tables.mcp_clients.length, before);
  });
  await t.test("registration accepts Claude's callback as a public client, and prunes a day-old unused one", async () => {
    const r = await call("/oauth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [CLAUDE], token_endpoint_auth_method: "none", client_name: "Claude <b>" }),
    });
    assert.equal(r.status, 201, r.text);
    const body = r.json();
    assert.match(body.client_id, /^cnmcp_client_/);
    assert.equal(body.client_secret, undefined, "a public client gets no secret");
    assert.equal(body.token_endpoint_auth_method, "none");
    assert.equal(r.headers.get("cache-control"), "no-store");
    clientId = body.client_id;
    const row = tables.mcp_clients.find((c) => c.client_id === clientId);
    assert.ok(row);
    assert.deepEqual(row.redirect_uris, [CLAUDE]);
    assert.equal(row.secret_hash, null);
    assert.ok(!tables.mcp_clients.some((c) => c.client_id === OLD_UNUSED), "the unused day-old registration is pruned");
    assert.ok(tables.mcp_clients.some((c) => c.client_id === OLD_USED), "a used one is kept");
  });
  let confidential = null;
  await t.test("a confidential client's secret is returned once and stored only as its hash", async () => {
    const r = await call("/oauth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [CLAUDE], token_endpoint_auth_method: "client_secret_post" }),
    });
    assert.equal(r.status, 201);
    confidential = r.json();
    assert.match(confidential.client_secret, /^cnmcp_cs_/);
    const row = tables.mcp_clients.find((c) => c.client_id === confidential.client_id);
    assert.equal(row.secret_hash, sha256(confidential.client_secret));
    assert.ok(!JSON.stringify(tables).includes(confidential.client_secret));
  });

  const authorizeQuery = (challenge, over) => "/oauth/authorize?" + formBody({
    response_type: "code", client_id: clientId, redirect_uri: CLAUDE,
    code_challenge: challenge, code_challenge_method: "S256",
    state: "st-xyz", scope: "reports", resource: SITE + "/mcp", ...(over || {}),
  });
  const writesSince = (n) => db.requests.slice(n).filter((q) => q.method !== "GET");

  // --- the authorize page ---------------------------------------------------------
  await t.test("signed out: the sign-in page, and nothing is written", async () => {
    const snapshot = JSON.stringify(tables);
    const n = db.requests.length;
    const r = await call(authorizeQuery(pkce().challenge));
    assert.equal(r.status, 200);
    assert.match(r.text, /Sign in to connect Claude/);
    assert.match(r.text, /fetch\('\/api\/account\/login'/);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.match(r.headers.get("x-robots-tag") || "", /noindex/);
    assert.equal(r.headers.get("x-frame-options"), "SAMEORIGIN", "the page cannot be framed");
    assert.match(r.headers.get("content-security-policy") || "", /frame-ancestors 'self'/);
    assert.doesNotMatch(r.headers.get("content-security-policy") || "", /form-action/,
      "form-action would block the 302 to claude.ai");
    assert.deepEqual(writesSince(n), [], "a GET of the authorize page writes nothing");
    assert.equal(JSON.stringify(tables), snapshot);
  });
  await t.test("a bad client or a bad redirect is an error page, never a redirect", async () => {
    const bad = await call(authorizeQuery(pkce().challenge, { client_id: "cnmcp_client_NOPENOPENOPENOPENOPENO" }));
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get("location"), null);
    const foreign = await call(authorizeQuery(pkce().challenge, { redirect_uri: "https://evil.example/cb" }));
    assert.equal(foreign.status, 400);
    assert.equal(foreign.headers.get("location"), null);
  });
  await t.test("plain PKCE goes back to Claude with invalid_request, state and iss", async () => {
    const r = await call(authorizeQuery("x".repeat(43), { code_challenge_method: "plain" }), { headers: { cookie: cookieFor(TESTER) } });
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get("location"));
    assert.equal(loc.origin + loc.pathname, CLAUDE);
    assert.equal(loc.searchParams.get("error"), "invalid_request");
    assert.equal(loc.searchParams.get("state"), "st-xyz");
    assert.equal(loc.searchParams.get("iss"), SITE);
    assert.equal(loc.searchParams.get("code"), null);
  });

  // The page's own csrf, read off the consent form.
  const csrfOf = (html) => {
    const m = /name="csrf" value="([^"]+)"/.exec(html);
    return m ? m[1] : "";
  };
  const postConsent = (user, fields, headers) => call("/oauth/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookieFor(user), origin: SITE, ...(headers || {}) },
    body: formBody(fields),
  });
  const fieldsFor = (challenge, csrf, extra) => ({
    response_type: "code", client_id: clientId, redirect_uri: CLAUDE, code_challenge: challenge,
    code_challenge_method: "S256", state: "st-xyz", scope: "reports", resource: SITE + "/mcp",
    csrf, decision: "allow", ...(extra || {}),
  });

  await t.test("a free account: the not-entitled page, and its POST mints no code", async () => {
    const { challenge } = pkce();
    const n = db.requests.length;
    // The admin key and the admin cookie change nothing here (rule 1).
    const exp = Date.now() + 3600 * 1000;
    const adminCookie = `cn_admin=${exp}.${crypto.createHmac("sha256", ADMIN_KEY).update(`admin:${exp}`).digest("hex")}`;
    const r = await call(authorizeQuery(challenge), { headers: { cookie: `${cookieFor(FREE)}; ${adminCookie}`, "x-admin-key": ADMIN_KEY } });
    assert.equal(r.status, 200);
    assert.match(r.text, /Connecting Claude is part of Pro/);
    assert.equal(csrfOf(r.text), "", "no consent form for an account that cannot connect");
    assert.deepEqual(writesSince(n), []);
    // A csrf minted exactly as the server would (the suite knows the key):
    // only the entitlement re-check stands between this POST and a code.
    const csrf = M.consentMac({
      sessionHash: sha256("tok-" + FREE.id), clientId, redirectUri: CLAUDE, codeChallenge: challenge,
      secret: SERVICE_KEY, now: Date.now(),
    });
    const post = await postConsent(FREE, fieldsFor(challenge, csrf), { "x-admin-key": ADMIN_KEY });
    assert.equal(post.status, 403);
    assert.match(post.text, /Connecting Claude is part of Pro/,
      "refused by the entitlement re-check, not by the csrf (which was good)");
    assert.equal(post.headers.get("location"), null);
    assert.equal(tables.mcp_codes.length, 0);
    assert.equal(tables.mcp_grants.length, 0);
  });

  // One consent, start to finish: { code, verifier, location }.
  async function consent(user, opts = {}) {
    const p = pkce();
    const page = await call(authorizeQuery(p.challenge), { headers: { cookie: cookieFor(user) } });
    assert.equal(page.status, 200, page.text.slice(0, 200));
    assert.match(page.text, /Let Claude use your CompNinja account\?/);
    const csrf = csrfOf(page.text);
    assert.ok(csrf, "the consent page carries a csrf");
    const r = await postConsent(user, fieldsFor(p.challenge, csrf, opts.privateComps ? { private_comps: "1" } : {}));
    assert.equal(r.status, 302, r.text.slice(0, 300));
    const loc = new URL(r.headers.get("location"));
    return { ...p, code: loc.searchParams.get("code"), location: loc, csrf, response: r };
  }

  await t.test("a tester: the consent page writes nothing either", async () => {
    const n = db.requests.length;
    const r = await call(authorizeQuery(pkce().challenge), { headers: { cookie: cookieFor(TESTER) } });
    assert.equal(r.status, 200);
    assert.match(r.text, /Signed in as tester@lender\.example/);
    assert.match(r.text, /Claude &lt;b&gt;/, "the registrant's name is escaped");
    assert.match(r.text, /claude\.ai/);
    assert.match(r.text, /<input type="checkbox" name="private_comps" value="1"\/>/, "the box ships unticked");
    assert.deepEqual(writesSince(n), []);
  });
  await t.test("a tester: no csrf, a wrong csrf, or a wrong Origin is a 403 and no code", async () => {
    const p = pkce();
    const page = await call(authorizeQuery(p.challenge), { headers: { cookie: cookieFor(TESTER) } });
    const csrf = csrfOf(page.text);
    const noCsrf = await postConsent(TESTER, fieldsFor(p.challenge, undefined));
    assert.equal(noCsrf.status, 403);
    const otherChallenge = await postConsent(TESTER, fieldsFor(pkce().challenge, csrf));
    assert.equal(otherChallenge.status, 403, "the csrf is bound to the challenge it was drawn with");
    const otherUser = await postConsent(RESET, fieldsFor(p.challenge, csrf));
    assert.equal(otherUser.status, 403, "the csrf is bound to the session it was drawn for");
    const evil = await postConsent(TESTER, fieldsFor(p.challenge, csrf), { origin: "https://evil.example" });
    assert.equal(evil.status, 403);
    const noOrigin = await call("/oauth/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookieFor(TESTER) },
      body: formBody(fieldsFor(p.challenge, csrf)),
    });
    assert.equal(noOrigin.status, 403, "neither Origin nor Referer is a refusal");
    for (const r of [noCsrf, otherChallenge, otherUser, evil, noOrigin]) {
      assert.equal(r.headers.get("location"), null);
      assert.match(r.text, /This request was refused/);
    }
    assert.equal(tables.mcp_codes.length, 0);
  });
  await t.test("a tester: Cancel goes back to Claude with access_denied", async () => {
    const p = pkce();
    const page = await call(authorizeQuery(p.challenge), { headers: { cookie: cookieFor(TESTER) } });
    const r = await postConsent(TESTER, fieldsFor(p.challenge, csrfOf(page.text), { decision: "deny" }));
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get("location"));
    assert.equal(loc.searchParams.get("error"), "access_denied");
    assert.equal(loc.searchParams.get("code"), null);
    assert.equal(tables.mcp_codes.length, 0);
  });

  let first = null;
  await t.test("a tester: Allow is a 302 to Claude with code, state and iss; the code is stored hashed", async () => {
    first = await consent(TESTER);
    assert.equal(first.location.origin + first.location.pathname, CLAUDE);
    assert.match(first.code, /^cnmcp_c_/);
    assert.equal(first.location.searchParams.get("state"), "st-xyz");
    assert.equal(first.location.searchParams.get("iss"), SITE);
    assert.equal(first.response.headers.get("cache-control"), "no-store");
    const row = tables.mcp_codes.find((c) => c.code_hash === sha256(first.code));
    assert.ok(row, "the code is found by its hash");
    assert.equal(row.user_id, TESTER.id);
    assert.equal(row.redirect_uri, CLAUDE);
    assert.equal(row.resource, SITE + "/mcp");
    assert.equal(row.scope, "reports", "unticked: no private comps");
    assert.ok(!JSON.stringify(tables).includes(first.code), "the raw code is stored nowhere");
    const client = tables.mcp_clients.find((c) => c.client_id === clientId);
    assert.ok(client.last_used_at, "a consented client is stamped used, so the prune never takes it");
  });

  const tokenCall = (fields, headers) => call("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(headers || {}) },
    body: formBody(fields),
  });
  const exchange = (c, over) => tokenCall({
    grant_type: "authorization_code", code: c.code, redirect_uri: CLAUDE, client_id: clientId,
    code_verifier: c.verifier, resource: SITE + "/mcp", ...(over || {}),
  });
  const mcp = (token, init = {}) => call("/mcp", {
    method: "POST",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
    body: init.body === undefined && (init.method || "POST") === "POST"
      ? JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) : init.body,
  });

  await t.test("token: a bad verifier is invalid_grant, and the code is spent", async () => {
    const r = await exchange(first, { code_verifier: pkce().verifier });
    assert.equal(r.status, 400);
    assert.equal(r.json().error, "invalid_grant");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(tables.mcp_tokens.length, 0);
    const again = await exchange(first);
    assert.equal(again.status, 400, "a spent code never buys tokens, even with the right verifier");
    assert.equal(tables.mcp_tokens.length, 0);
  });

  let tokens = null;
  let second = null;
  await t.test("token: a good verifier gets a pair, never cached, stored as hashes", async () => {
    second = await consent(TESTER, { privateComps: true });
    const r = await exchange(second);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("pragma"), "no-cache");
    tokens = r.json();
    assert.match(tokens.access_token, /^cnmcp_at_/);
    assert.match(tokens.refresh_token, /^cnmcp_rt_/);
    assert.equal(tokens.token_type, "Bearer");
    assert.equal(tokens.expires_in, 3600);
    assert.equal(tokens.scope, "reports private_comps", "the ticked box rides the grant");
    const row = tables.mcp_tokens.find((x) => x.access_hash === sha256(tokens.access_token));
    assert.ok(row);
    assert.equal(row.refresh_hash, sha256(tokens.refresh_token));
    const dump = JSON.stringify(tables);
    assert.ok(!dump.includes(tokens.access_token) && !dump.includes(tokens.refresh_token), "no raw token at rest");
  });

  await t.test("/mcp: a good token is answered with the tools its grant sees", async () => {
    const r = await mcp(tokens.access_token);
    assert.equal(r.status, 200, r.text);
    const body = r.json();
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.id, 7);
    // A tester with the private-comps box ticked sees every tool.
    assert.deepEqual(body.result.tools.map((x) => x.name).sort(),
      ["bulk_value", "collateral_check", "get_report", "list_my_comps", "list_reports", "run_comp_report"]);
    const unknown = await mcp(tokens.access_token, { body: JSON.stringify({ jsonrpc: "2.0", id: 8, method: "resources/list" }) });
    assert.deepEqual(unknown.json(), { jsonrpc: "2.0", id: 8, error: { code: -32601, message: "Method not found" } });
    const get = await mcp(tokens.access_token, { method: "GET" });
    assert.equal(get.status, 405);
    const evil = await mcp(tokens.access_token, { headers: { origin: "https://evil.example" } });
    assert.equal(evil.status, 403, "a browser page on another origin is refused");
    const claude = await mcp(tokens.access_token, { headers: { origin: "https://claude.ai" } });
    assert.equal(claude.status, 200);
  });

  await t.test("/mcp: no token, a cookie, or the admin key is a 401 pointing at the metadata", async () => {
    const bare = await mcp(null);
    assert.equal(bare.status, 401);
    const wa = bare.headers.get("www-authenticate");
    assert.equal(wa, `Bearer resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp"`);
    const cookieOnly = await mcp(null, { headers: { cookie: cookieFor(TESTER) } });
    assert.equal(cookieOnly.status, 401, "cn_session is never read on /mcp");
    const exp = Date.now() + 3600 * 1000;
    const admin = await mcp(null, { headers: {
      "x-admin-key": ADMIN_KEY,
      cookie: `${cookieFor(TESTER)}; cn_admin=${exp}.${crypto.createHmac("sha256", ADMIN_KEY).update(`admin:${exp}`).digest("hex")}`,
    } });
    assert.equal(admin.status, 401, "x-admin-key and the admin cookie change nothing");
    const junk = await mcp("cnmcp_at_" + "A".repeat(43));
    assert.equal(junk.status, 401);
    assert.match(junk.headers.get("www-authenticate"), /error="invalid_token"/);
    const refreshAsAccess = await mcp(tokens.refresh_token);
    assert.equal(refreshAsAccess.status, 401, "a refresh token is not an access token");
  });

  await t.test("token: presenting a code twice revokes its grant, and its access token stops working", async () => {
    const r = await exchange(second);
    assert.equal(r.status, 400);
    assert.equal(r.json().error, "invalid_grant");
    const row = tables.mcp_codes.find((c) => c.code_hash === sha256(second.code));
    const grant = tables.mcp_grants.find((g) => g.id === row.grant_id);
    assert.ok(grant.revoked_at, "the grant is revoked");
    assert.ok(tables.mcp_tokens.filter((x) => x.grant_id === grant.id).every((x) => x.revoked_at));
    const after = await mcp(tokens.access_token);
    assert.equal(after.status, 401);
  });

  // A fresh pair on a fresh grant, for refresh and revocation.
  async function freshPair(user) {
    const c = await consent(user);
    const r = await exchange(c);
    assert.equal(r.status, 200, r.text);
    return r.json();
  }

  await t.test("refresh rotates; replaying the old refresh token revokes the grant", async () => {
    const pair = await freshPair(TESTER);
    const r = await tokenCall({ grant_type: "refresh_token", refresh_token: pair.refresh_token, client_id: clientId });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const next = r.json();
    assert.notEqual(next.access_token, pair.access_token);
    assert.notEqual(next.refresh_token, pair.refresh_token);
    const old = tables.mcp_tokens.find((x) => x.refresh_hash === sha256(pair.refresh_token));
    assert.ok(old.rotated_at, "the old refresh token is marked rotated");
    assert.equal((await mcp(next.access_token)).status, 200);
    // The replay.
    const replay = await tokenCall({ grant_type: "refresh_token", refresh_token: pair.refresh_token, client_id: clientId });
    assert.equal(replay.status, 400);
    assert.equal(replay.json().error, "invalid_grant");
    assert.ok(tables.mcp_grants.find((g) => g.id === old.grant_id).revoked_at, "reuse revokes the grant");
    assert.equal((await mcp(next.access_token)).status, 401, "and every token on it");
    const after = await tokenCall({ grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: clientId });
    assert.equal(after.status, 400, "the newest refresh token dies with its grant");
  });

  await t.test("refresh: another client cannot use the token; a wider scope is refused", async () => {
    const pair = await freshPair(TESTER);
    const wider = await tokenCall({ grant_type: "refresh_token", refresh_token: pair.refresh_token, client_id: clientId, scope: "reports private_comps" });
    assert.equal(wider.status, 400);
    assert.equal(wider.json().error, "invalid_scope");
    const stranger = await tokenCall({
      grant_type: "refresh_token", refresh_token: pair.refresh_token,
      client_id: confidential.client_id, client_secret: "cnmcp_cs_wrong",
    });
    assert.equal(stranger.status, 401, "a confidential client with a wrong secret is invalid_client");
    assert.equal(stranger.json().error, "invalid_client");
  });

  await t.test("revocation (RFC 7009): 200 either way, and the token stops working", async () => {
    const pair = await freshPair(TESTER);
    const unknown = await call("/oauth/revoke", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: formBody({ token: "cnmcp_at_" + "B".repeat(43), client_id: clientId }),
    });
    assert.equal(unknown.status, 200);
    const r = await call("/oauth/revoke", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: formBody({ token: pair.refresh_token, token_type_hint: "refresh_token", client_id: clientId }),
    });
    assert.equal(r.status, 200);
    assert.equal((await mcp(pair.access_token)).status, 401);
  });

  await t.test("Connected apps lists the member's own consents and Disconnect revokes one", async () => {
    const pair = await freshPair(TESTER);
    const list = await call("/api/account/connections", { headers: { cookie: cookieFor(TESTER) } });
    assert.equal(list.status, 200, list.text);
    const conns = list.json().connections;
    assert.ok(conns.length >= 1);
    for (const c of conns) {
      assert.deepEqual(Object.keys(c).sort(), ["connected_at", "expires_at", "id", "last_used_at", "name", "private_comps"]);
      assert.equal(c.name, "Claude <b>", "the registrant's words, for the page to escape");
    }
    const grantId = tables.mcp_tokens.find((x) => x.access_hash === sha256(pair.access_token)).grant_id;
    assert.ok(conns.some((c) => c.id === grantId));
    const freeList = await call("/api/account/connections", { headers: { cookie: cookieFor(FREE) } });
    assert.deepEqual(freeList.json().connections, [], "another account sees none of them");
    const notTheirs = await call(`/api/account/connections?id=${grantId}`, { method: "DELETE", headers: { cookie: cookieFor(FREE) } });
    assert.equal(notTheirs.status, 404, "an id that is not theirs matches nothing");
    assert.equal((await mcp(pair.access_token)).status, 200);
    const signedOut = await call(`/api/account/connections?id=${grantId}`, { method: "DELETE" });
    assert.equal(signedOut.status, 401);
    const del = await call(`/api/account/connections?id=${grantId}`, { method: "DELETE", headers: { cookie: cookieFor(TESTER) } });
    assert.equal(del.status, 200);
    assert.equal((await mcp(pair.access_token)).status, 401);
    const after = (await call("/api/account/connections", { headers: { cookie: cookieFor(TESTER) } })).json().connections;
    assert.ok(!after.some((c) => c.id === grantId));
  });

  await t.test("a password reset revokes the account's connector tokens", async () => {
    const pair = await freshPair(RESET);
    assert.equal((await mcp(pair.access_token)).status, 200);
    const r = await call("/api/account/reset", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "reset-link-token", password: "a-new-password-1" }),
    });
    assert.equal(r.status, 200, r.text);
    assert.equal((await mcp(pair.access_token)).status, 401, "the in-process cache is cleared too");
    assert.ok(tables.mcp_grants.filter((g) => g.user_id === RESET.id).every((g) => g.revoked_at));
    const refresh = await tokenCall({ grant_type: "refresh_token", refresh_token: pair.refresh_token, client_id: clientId });
    assert.equal(refresh.status, 400);
  });

  await t.test("no Location and no body but the token endpoint's ever held a token", async () => {
    assert.ok(seen.length > 40, "the suite read enough answers to mean something");
    for (const s of seen) {
      assert.doesNotMatch(s.location, /cnmcp_at_|cnmcp_rt_/, `${s.method} ${s.path}`);
      if (s.path === "/oauth/token") continue;
      assert.doesNotMatch(s.text, /cnmcp_at_|cnmcp_rt_/, `${s.method} ${s.path}`);
    }
    assert.deepEqual(db.unparsed, [], "every query the connector sent is one the stand-in understands");
  });
});
