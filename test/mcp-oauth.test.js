// The Claude connector's authorization rules (mcp-oauth.js), with nothing
// running. The route suite (mcp-run.test.js) proves they are wired; this one
// proves what they decide, including every way a redirect, a resume path or a
// consent MAC can be bent and must still be refused.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const M = require("../mcp-oauth.js");

const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const CLAUDE_COM = "https://claude.com/api/mcp/auth_callback";
const SITE = "https://compninja.co";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const CLIENT = { client_id: "cnmcp_client_AAAAAAAAAAAAAAAAAAAAAA", redirect_uris: [CLAUDE] };

function authParams(over) {
  return {
    response_type: "code",
    client_id: CLIENT.client_id,
    redirect_uri: CLAUDE,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "st-123",
    scope: "reports",
    resource: SITE + "/mcp",
    ...over,
  };
}

test("PKCE S256: the RFC 7636 Appendix B vector", async (t) => {
  await t.test("the published verifier matches the published challenge", () => {
    assert.equal(M.pkceS256Ok("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", CHALLENGE), true);
  });
  await t.test("one character off is refused", () => {
    assert.equal(M.pkceS256Ok("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXl", CHALLENGE), false);
  });
  await t.test("a plain challenge (verifier === challenge) is refused", () => {
    const v = "a".repeat(43);
    assert.equal(M.pkceS256Ok(v, v), false);
  });
  await t.test("too short, too long, bad characters and non-strings are refused", () => {
    assert.equal(M.pkceS256Ok("short", CHALLENGE), false);
    assert.equal(M.pkceS256Ok("a".repeat(129), CHALLENGE), false);
    assert.equal(M.pkceS256Ok("dBjftJeZ4CVP mB92K27uhbUJU1p1r_wW1gFWFOEjXk", CHALLENGE), false);
    assert.equal(M.pkceS256Ok(null, CHALLENGE), false);
    assert.equal(M.pkceS256Ok("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", CHALLENGE + "="), false);
  });
});

test("the redirect allowlist is an exact string match", async (t) => {
  await t.test("Claude's two callbacks are allowed", () => {
    assert.equal(M.redirectAllowed(CLAUDE), true);
    assert.equal(M.redirectAllowed(CLAUDE_COM), true);
  });
  const bent = {
    "subdomain trick": "https://claude.ai.evil.com/api/mcp/auth_callback",
    "userinfo trick": "https://claude.ai@evil.com/api/mcp/auth_callback",
    "http": "http://claude.ai/api/mcp/auth_callback",
    "trailing slash": CLAUDE + "/",
    "query": CLAUDE + "?x=1",
    "fragment": CLAUDE + "#x",
    "case": "https://Claude.ai/api/mcp/auth_callback",
    "path case": "https://claude.ai/api/MCP/auth_callback",
    "port": "https://claude.ai:443/api/mcp/auth_callback",
    "leading space": " " + CLAUDE,
    "another path": "https://claude.ai/api/mcp/auth_callback2",
    "empty": "",
  };
  for (const [name, uri] of Object.entries(bent)) {
    await t.test(`refused: ${name}`, () => assert.equal(M.redirectAllowed(uri), false, uri));
  }
  await t.test("non-strings are refused", () => {
    assert.equal(M.redirectAllowed(null), false);
    assert.equal(M.redirectAllowed([CLAUDE]), false);
  });
});

test("validateRegistration", async (t) => {
  await t.test("Claude's callback is accepted; a public client stays public", () => {
    const r = M.validateRegistration({ redirect_uris: [CLAUDE], token_endpoint_auth_method: "none", client_name: "Claude" });
    assert.equal(r.ok, true);
    assert.deepEqual(r.value, { redirectUris: [CLAUDE], clientName: "Claude", authMethod: "none" });
  });
  await t.test("an absent auth method is client_secret_basic (RFC 7591 §2)", () => {
    assert.equal(M.validateRegistration({ redirect_uris: [CLAUDE] }).value.authMethod, "client_secret_basic");
  });
  await t.test("one foreign redirect among good ones refuses the whole registration", () => {
    const r = M.validateRegistration({ redirect_uris: [CLAUDE, "https://evil.example/cb"] });
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_redirect_uri");
  });
  await t.test("missing or empty redirect_uris is refused", () => {
    assert.equal(M.validateRegistration({}).error, "invalid_redirect_uri");
    assert.equal(M.validateRegistration({ redirect_uris: [] }).error, "invalid_redirect_uri");
    assert.equal(M.validateRegistration(null).error, "invalid_client_metadata");
    assert.equal(M.validateRegistration([CLAUDE]).error, "invalid_client_metadata");
  });
  await t.test("unknown auth methods, grant types and response types are refused", () => {
    assert.equal(M.validateRegistration({ redirect_uris: [CLAUDE], token_endpoint_auth_method: "private_key_jwt" }).error, "invalid_client_metadata");
    assert.equal(M.validateRegistration({ redirect_uris: [CLAUDE], grant_types: ["implicit"] }).error, "invalid_client_metadata");
    assert.equal(M.validateRegistration({ redirect_uris: [CLAUDE], response_types: ["token"] }).error, "invalid_client_metadata");
  });
  await t.test("the client name is cleaned and capped", () => {
    const r = M.validateRegistration({ redirect_uris: [CLAUDE], client_name: "  Evil‮oc\n\tApp" + "x".repeat(200) });
    assert.equal(r.ok, true);
    assert.ok(!/[‮\n\t]/.test(r.value.clientName));
    assert.ok(r.value.clientName.length <= M.CLIENT_NAME_MAX);
    assert.ok(r.value.clientName.startsWith("Evil oc App"));
  });
});

test("validateAuthorize", async (t) => {
  const opts = { client: CLIENT, resource: SITE + "/mcp" };
  await t.test("a good request passes, bound to the one resource", () => {
    const r = M.validateAuthorize(authParams(), opts);
    assert.equal(r.ok, true);
    assert.equal(r.value.resource, SITE + "/mcp");
    assert.equal(r.value.scope, "reports");
    assert.equal(r.value.state, "st-123");
  });
  await t.test("no resource parameter binds to the one resource", () => {
    const r = M.validateAuthorize(authParams({ resource: undefined }), opts);
    assert.equal(r.ok, true);
    assert.equal(r.value.resource, SITE + "/mcp");
  });
  await t.test("an unknown client is FATAL: an error page, never a redirect", () => {
    const r = M.validateAuthorize(authParams(), { ...opts, client: null });
    assert.equal(r.ok, false);
    assert.equal(r.fatal, true);
    assert.equal(r.redirectUri, undefined);
  });
  await t.test("a redirect not registered for this client is FATAL", () => {
    const r = M.validateAuthorize(authParams({ redirect_uri: CLAUDE_COM }), opts);
    assert.equal(r.fatal, true);
  });
  await t.test("a foreign redirect is FATAL even if the row somehow lists it", () => {
    const evil = "https://evil.example/cb";
    const r = M.validateAuthorize(authParams({ redirect_uri: evil }), { ...opts, client: { ...CLIENT, redirect_uris: [evil] } });
    assert.equal(r.fatal, true);
  });
  await t.test("a repeated client_id or redirect_uri is FATAL", () => {
    assert.equal(M.validateAuthorize(authParams(), { ...opts, repeated: ["redirect_uri"] }).fatal, true);
    assert.equal(M.validateAuthorize(authParams(), { ...opts, repeated: ["client_id"] }).fatal, true);
  });
  await t.test("plain PKCE, a missing method and a malformed challenge redirect with invalid_request", () => {
    for (const over of [{ code_challenge_method: "plain" }, { code_challenge_method: undefined }, { code_challenge: "short" }, { code_challenge: undefined }]) {
      const r = M.validateAuthorize(authParams(over), opts);
      assert.equal(r.ok, false);
      assert.equal(r.fatal, false);
      assert.equal(r.error, "invalid_request", JSON.stringify(over));
      assert.equal(r.redirectUri, CLAUDE);
      assert.equal(r.state, "st-123");
    }
  });
  await t.test("other errors redirect with their own codes", () => {
    assert.equal(M.validateAuthorize(authParams({ response_type: "token" }), opts).error, "unsupported_response_type");
    assert.equal(M.validateAuthorize(authParams({ scope: "reports admin" }), opts).error, "invalid_scope");
    assert.equal(M.validateAuthorize(authParams({ resource: "https://evil.example/mcp" }), opts).error, "invalid_target");
    assert.equal(M.validateAuthorize(authParams(), { ...opts, repeated: ["scope"] }).error, "invalid_request");
  });
  await t.test("an over-long state is refused and not echoed", () => {
    const r = M.validateAuthorize(authParams({ state: "s".repeat(M.STATE_MAX + 1) }), opts);
    assert.equal(r.error, "invalid_request");
    assert.equal(r.state, "");
  });
  await t.test("readParams reports repeated names", () => {
    const { params, repeated } = M.readParams(new URLSearchParams("a=1&b=2&a=3"));
    assert.deepEqual(params, { a: "1", b: "2" });
    assert.deepEqual(repeated, ["a"]);
  });
  await t.test("the redirect carries code, state and iss, and nothing else", () => {
    const u = new URL(M.authorizeRedirectUrl({ redirectUri: CLAUDE, code: "cnmcp_c_x", state: "s 1", iss: SITE + "/" }));
    assert.equal(u.origin + u.pathname, CLAUDE);
    assert.equal(u.searchParams.get("code"), "cnmcp_c_x");
    assert.equal(u.searchParams.get("state"), "s 1");
    assert.equal(u.searchParams.get("iss"), SITE);
    assert.deepEqual([...u.searchParams.keys()].sort(), ["code", "iss", "state"]);
  });
});

test("scopes", async (t) => {
  await t.test("reports is always there; private_comps only when asked", () => {
    assert.deepEqual(M.parseScope("").scopes, ["reports"]);
    assert.deepEqual(M.parseScope(undefined).scopes, ["reports"]);
    assert.deepEqual(M.parseScope("private_comps").scopes, ["reports", "private_comps"]);
    assert.deepEqual(M.parseScope("private_comps  reports").scopes, ["reports", "private_comps"]);
  });
  await t.test("an unknown scope is refused", () => {
    assert.equal(M.parseScope("reports write").ok, false);
  });
  await t.test("grant scope follows the box, and hasScope reads it", () => {
    assert.equal(M.grantScope(false), "reports");
    assert.equal(M.grantScope(true), "reports private_comps");
    assert.equal(M.hasScope("reports private_comps", "private_comps"), true);
    assert.equal(M.hasScope("reports", "private_comps"), false);
    assert.equal(M.hasScope("reports private_compsX", "private_comps"), false);
  });
});

test("safeResumePath accepts our authorize page and nothing else", async (t) => {
  await t.test("the authorize page with its query is accepted", () => {
    const p = "/oauth/authorize?response_type=code&client_id=x&state=a%20b";
    assert.equal(M.safeResumePath(p), p);
  });
  const bent = {
    "protocol-relative": "//evil.example/oauth/authorize?x=1",
    "absolute": "https://evil.example/oauth/authorize?x=1",
    "userinfo after the path": "/oauth/authorize@evil.example",
    "another path": "/desk",
    "authorize with no query": "/oauth/authorize",
    "a lookalike path": "/oauth/authorizeX?x=1",
    "CR LF": "/oauth/authorize?x=1\r\nSet-Cookie: a=b",
    "LF": "/oauth/authorize?x=1\nx",
    "tab": "/oauth/authorize?x=1\tx",
    "backslash": "/oauth/authorize?x=\\evil",
    "fragment": "/oauth/authorize?x=1#frag",
    "non-ASCII": "/oauth/authorize?x=é",
    "space": "/oauth/authorize?x= 1",
    "over 2 KB": "/oauth/authorize?x=" + "a".repeat(2100),
    "empty": "",
  };
  for (const [name, p] of Object.entries(bent)) {
    await t.test(`refused: ${name}`, () => assert.equal(M.safeResumePath(p), "", JSON.stringify(p)));
  }
  await t.test("non-strings are refused", () => {
    assert.equal(M.safeResumePath(null), "");
    assert.equal(M.safeResumePath(["/oauth/authorize?x=1"]), "");
  });
});

test("the consent MAC is bound to its session, request and expiry", async (t) => {
  const base = {
    sessionHash: crypto.createHash("sha256").update("tok").digest("hex"),
    clientId: CLIENT.client_id, redirectUri: CLAUDE, codeChallenge: CHALLENGE,
    secret: "service-key",
  };
  const now = 1_800_000_000_000;
  const mac = M.consentMac({ ...base, now });
  await t.test("it checks against exactly what it was minted for", () => {
    assert.ok(mac);
    assert.equal(M.checkConsentMac(mac, { ...base, now }), true);
    assert.equal(M.checkConsentMac(mac, { ...base, now: now + 14 * 60 * 1000 }), true);
  });
  const changes = {
    "another session": { sessionHash: "0".repeat(64) },
    "another client": { clientId: "cnmcp_client_BBBBBBBBBBBBBBBBBBBBBB" },
    "another redirect": { redirectUri: CLAUDE_COM },
    "another challenge": { codeChallenge: "A".repeat(43) },
    "another key": { secret: "other-key" },
  };
  for (const [name, over] of Object.entries(changes)) {
    await t.test(`refused for ${name}`, () => assert.equal(M.checkConsentMac(mac, { ...base, ...over, now }), false));
  }
  await t.test("refused once 15 minutes have passed", () => {
    assert.equal(M.checkConsentMac(mac, { ...base, now: now + 15 * 60 * 1000 + 1 }), false);
  });
  await t.test("a forged far-future expiry is refused even with a matching MAC shape", () => {
    const far = M.consentMac({ ...base, now: now + 60 * 60 * 1000 });
    assert.equal(M.checkConsentMac(far, { ...base, now }), false);
  });
  await t.test("tampering with the expiry breaks the MAC", () => {
    const [exp, sig] = mac.split(".");
    const later = (parseInt(exp, 36) + 1000).toString(36);
    assert.equal(M.checkConsentMac(`${later}.${sig}`, { ...base, now }), false);
  });
  await t.test("garbage and missing inputs are refused", () => {
    assert.equal(M.checkConsentMac("", { ...base, now }), false);
    assert.equal(M.checkConsentMac("x.y", { ...base, now }), false);
    assert.equal(M.checkConsentMac(mac, { ...base, sessionHash: "", now }), false);
    assert.equal(M.consentMac({ ...base, secret: "", now }), "");
  });
  await t.test("a colon inside a field cannot shift a boundary", () => {
    const a = M.consentMac({ ...base, clientId: "a:b", redirectUri: "c", now });
    assert.equal(M.checkConsentMac(a, { ...base, clientId: "a", redirectUri: "b:c", now }), false);
  });
});

test("consentOriginOk: our own page only", async (t) => {
  await t.test("the site's origin passes, by Origin or by Referer", () => {
    assert.equal(M.consentOriginOk({ origin: SITE, siteUrl: SITE }), true);
    assert.equal(M.consentOriginOk({ referer: SITE + "/oauth/authorize?x=1", siteUrl: SITE }), true);
  });
  await t.test("another origin, a null origin or neither header is refused", () => {
    assert.equal(M.consentOriginOk({ origin: "https://evil.example", siteUrl: SITE }), false);
    assert.equal(M.consentOriginOk({ origin: "null", siteUrl: SITE }), false);
    assert.equal(M.consentOriginOk({ siteUrl: SITE }), false);
    assert.equal(M.consentOriginOk({ referer: "https://compninja.co.evil.example/x", siteUrl: SITE }), false);
  });
  await t.test("an Origin that disagrees wins over a good Referer", () => {
    assert.equal(M.consentOriginOk({ origin: "https://evil.example", referer: SITE + "/", siteUrl: SITE }), false);
  });
  await t.test("a localhost host is its own origin (development)", () => {
    assert.equal(M.consentOriginOk({ origin: "http://localhost:3000", siteUrl: SITE, host: "localhost:3000" }), true);
    assert.equal(M.consentOriginOk({ origin: "http://localhost:3000", siteUrl: SITE, host: "compninja.co" }), false);
  });
});

test("mcpOriginAllowed: Claude, the site, or none", () => {
  assert.equal(M.mcpOriginAllowed(undefined, SITE), true);
  assert.equal(M.mcpOriginAllowed("https://claude.ai", SITE), true);
  assert.equal(M.mcpOriginAllowed("https://claude.com", SITE), true);
  assert.equal(M.mcpOriginAllowed(SITE, SITE), true);
  assert.equal(M.mcpOriginAllowed("https://evil.example", SITE), false);
  assert.equal(M.mcpOriginAllowed("http://claude.ai", SITE), false);
});

test("secrets: prefixed, random, hashed", async (t) => {
  await t.test("each kind carries its prefix and 32 random bytes", () => {
    for (const p of [M.PREFIX.access, M.PREFIX.refresh, M.PREFIX.code, M.PREFIX.clientSecret]) {
      const s = M.mintSecret(p);
      assert.ok(s.startsWith(p));
      assert.equal(Buffer.from(s.slice(p.length), "base64url").length, 32);
      assert.notEqual(s, M.mintSecret(p));
    }
  });
  await t.test("an unknown prefix throws rather than minting something unscannable", () => {
    assert.throws(() => M.mintSecret("tok_"));
  });
  await t.test("client ids are prefixed public names", () => {
    assert.match(M.mintClientId(), /^cnmcp_client_[A-Za-z0-9_-]{22}$/);
  });
  await t.test("hashSecret is sha256 hex", () => {
    assert.equal(M.hashSecret("abc"), crypto.createHash("sha256").update("abc").digest("hex"));
  });
  await t.test("looksLike recognizes only our own shapes", () => {
    const at = M.mintSecret(M.PREFIX.access);
    assert.equal(M.looksLike("access", at), true);
    assert.equal(M.looksLike("refresh", at), false);
    assert.equal(M.looksLike("access", at + "x"), false);
    assert.equal(M.looksLike("access", "Bearer " + at), false);
  });
});

test("credentials in headers", async (t) => {
  await t.test("bearerFrom reads only the Authorization header", () => {
    assert.equal(M.bearerFrom({ authorization: "Bearer abc.DEF-1" }), "abc.DEF-1");
    assert.equal(M.bearerFrom({ authorization: "bearer abc" }), "abc");
    assert.equal(M.bearerFrom({ authorization: "Basic abc" }), "");
    assert.equal(M.bearerFrom({ cookie: "cn_session=abc" }), "");
    assert.equal(M.bearerFrom({}), "");
    assert.equal(M.bearerFrom({ authorization: "Bearer a b" }), "");
  });
  await t.test("parseBasicAuth decodes form-encoded credentials", () => {
    const enc = Buffer.from(`${encodeURIComponent("id:1")}:${encodeURIComponent("s e:cret")}`).toString("base64");
    assert.deepEqual(M.parseBasicAuth("Basic " + enc), { clientId: "id:1", clientSecret: "s e:cret" });
    assert.equal(M.parseBasicAuth("Bearer x"), null);
    assert.equal(M.parseBasicAuth("Basic " + Buffer.from("nocolon").toString("base64")), null);
  });
});

test("metadata documents and the 401 header", async (t) => {
  await t.test("RFC 9728 protected resource", () => {
    assert.deepEqual(M.protectedResourceMetadata(SITE + "/"), {
      resource: SITE + "/mcp",
      authorization_servers: [SITE],
      scopes_supported: ["reports", "private_comps"],
      bearer_methods_supported: ["header"],
      resource_name: "CompNinja",
    });
  });
  await t.test("RFC 8414 authorization server", () => {
    const m = M.authorizationServerMetadata(SITE);
    assert.equal(m.issuer, SITE);
    assert.equal(m.authorization_endpoint, SITE + "/oauth/authorize");
    assert.equal(m.token_endpoint, SITE + "/oauth/token");
    assert.equal(m.registration_endpoint, SITE + "/oauth/register");
    assert.equal(m.revocation_endpoint, SITE + "/oauth/revoke");
    assert.deepEqual(m.response_types_supported, ["code"]);
    assert.deepEqual(m.grant_types_supported, ["authorization_code", "refresh_token"]);
    assert.deepEqual(m.code_challenge_methods_supported, ["S256"]);
    assert.deepEqual(m.token_endpoint_auth_methods_supported, ["none", "client_secret_post", "client_secret_basic"]);
    assert.deepEqual(m.scopes_supported, ["reports", "private_comps"]);
    assert.equal(m.authorization_response_iss_parameter_supported, true);
  });
  await t.test("wwwAuthenticate points at the resource document; error only for a presented token", () => {
    const plain = M.wwwAuthenticate({ siteUrl: SITE });
    assert.equal(plain, `Bearer resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp"`);
    const bad = M.wwwAuthenticate({ siteUrl: SITE, invalidToken: true });
    assert.ok(bad.startsWith(plain));
    assert.match(bad, /error="invalid_token"/);
  });
  await t.test("the token response", () => {
    const r = M.tokenResponse({ accessToken: "a", refreshToken: "r", scope: "reports" });
    assert.deepEqual(r, { access_token: "a", token_type: "Bearer", expires_in: 3600, refresh_token: "r", scope: "reports" });
    assert.equal(M.tokenResponse({ accessToken: "a", refreshToken: "r", scope: "reports", expiresInSec: 120.4 }).expires_in, 120);
  });
  await t.test("the lifetimes the plan names", () => {
    assert.equal(M.CODE_TTL_MS, 10 * 60 * 1000);
    assert.equal(M.ACCESS_TTL_MS, 60 * 60 * 1000);
    assert.equal(M.REFRESH_TTL_MS, 30 * 24 * 60 * 60 * 1000);
    assert.equal(M.GRANT_TTL_MS, 90 * 24 * 60 * 60 * 1000);
    assert.equal(M.CONSENT_TTL_MS, 15 * 60 * 1000);
  });
});

test("the consent pages escape everything they are handed", async (t) => {
  const P = require("../mcp-consent-page.js");
  const evil = `"><script>alert(1)</script>'`;
  await t.test("consent: the client name, email and every hidden field are escaped", () => {
    const html = P.renderConsentPage({
      email: evil, clientName: evil, returnHost: "claude.ai",
      fields: { client_id: evil, state: evil, redirect_uri: CLAUDE, csrf: "x" },
    });
    assert.ok(!html.includes("<script>alert(1)"), "nothing a registrant or a URL wrote may run");
    assert.ok(!/value="[^"]*"><script/.test(html));
    assert.ok(html.includes("&quot;&gt;&lt;script&gt;"));
  });
  await t.test("consent: the box ships unticked, and the page says what an estimate is", () => {
    const html = P.renderConsentPage({ email: "a@b.co", clientName: "Claude", returnHost: "claude.ai", fields: {} });
    const box = /<input type="checkbox" name="private_comps"[^>]*>/.exec(html);
    assert.ok(box, "the private comps box is on the page");
    assert.ok(!/checked/.test(box[0]), "it must ship unticked");
    assert.match(html, /Also let Claude read your own comps\. They would leave CompNinja for Anthropic, the company that makes Claude\./);
    assert.match(html, /[Ee]stimates are automated, not appraisals/);
    assert.match(html, /Signed in as a@b\.co/);
    for (const f of P.CONSENT_FIELDS) assert.match(html, new RegExp(`name="${f}"`), f);
  });
  await t.test("sign-in: the Google link is escaped, and the only script is the login fetch", () => {
    const html = P.renderSignInPage({ googleHref: `/auth/google?next=${encodeURIComponent("/oauth/authorize?a=1&b=2")}"x` });
    assert.ok(!html.includes(`"x"`));
    assert.match(html, /fetch\('\/api\/account\/login'/);
    assert.ok(!/sendBeacon|XMLHttpRequest/.test(html));
    assert.equal((html.match(/<script>/g) || []).length, 1);
  });
  await t.test("not entitled and error pages escape too", () => {
    assert.ok(!P.renderNotEntitledPage({ email: evil, cancelHref: CLAUDE + "?error=access_denied" }).includes("<script>alert"));
    assert.ok(!P.renderErrorPage({ title: evil, message: evil }).includes("<script>alert"));
  });
  await t.test("no page is told it may be indexed", () => {
    for (const html of [P.renderSignInPage({}), P.renderErrorPage({})]) assert.match(html, /noindex/);
  });
});
