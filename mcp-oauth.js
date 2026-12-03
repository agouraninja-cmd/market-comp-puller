"use strict";
// ---------------------------------------------------------------------------
// The Claude connector's authorization server: the decision half
// (2026-12-03; plan docs/superpowers/plans/2026-12-03-mcp-connector.md §3).
//
// A member adds https://compninja.co/mcp to Claude as a custom connector, and
// Claude signs in on their behalf through OAuth 2.1: discovery (RFC 9728 and
// RFC 8414), dynamic client registration (RFC 7591), the authorization code
// with PKCE, refresh tokens, revocation (RFC 7009), the resource parameter
// (RFC 8707) and the `iss` parameter (RFC 9207).
//
// PURE, like email-verify.js and entitlements.js: no I/O, no clock reads, no
// environment. server.js owns the tables (migration 068), the cookie, the
// pages and the routes, and hands everything in, which is what lets `npm test`
// prove these rules with nothing running.
//
// THE RULES
//   1. A code is only ever delivered to Claude. A redirect URI must EQUAL one
//      of REDIRECT_URIS, string for string: no prefix match, no case folding,
//      no added slash, query or fragment. That is what makes open
//      registration safe: anybody may register, but whatever they register
//      can only send a code to claude.ai or claude.com.
//   2. PKCE S256 only. `plain` is refused, and so is a missing method
//      (OAuth 2.1 would default it to plain). Compared in constant time.
//   3. Every secret is random, prefixed and stored only as its sha256 hash:
//      access tokens `cnmcp_at_`, refresh tokens `cnmcp_rt_`, codes
//      `cnmcp_c_`, client secrets `cnmcp_cs_`. The prefix is for secret
//      scanners and log greps; client ids (`cnmcp_client_`) are public names,
//      not secrets.
//   4. The consent form's csrf field is an HMAC, domain-separated, over the
//      hash of the member's session token, the client, the redirect, the PKCE
//      challenge and an expiry 15 minutes out. A form built for one session
//      and one request is good for nothing else.
//   5. Where to come back to after "Continue with Google" is a path on this
//      site that starts `/oauth/authorize?` and nothing else: no scheme, no
//      host, no backslash, no control character, at most 2 KB.
//   6. Fails closed: anything this file cannot read is refused.
// ---------------------------------------------------------------------------

const crypto = require("node:crypto");

// Rule 1. Exactly these two strings.
const REDIRECT_URIS = Object.freeze([
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
]);
// Origins an MCP request may carry (the spec's DNS-rebinding rule): Claude's
// two, and the site's own. An absent Origin is a server-to-server call.
const CLAUDE_ORIGINS = Object.freeze(["https://claude.ai", "https://claude.com"]);

// `reports` is what every grant carries. `private_comps` is the consent
// page's unticked box: the member's own comps leaving for Anthropic.
const SCOPES = Object.freeze(["reports", "private_comps"]);
const DEFAULT_SCOPE = "reports";

const PREFIX = Object.freeze({
  access: "cnmcp_at_",
  refresh: "cnmcp_rt_",
  code: "cnmcp_c_",
  client: "cnmcp_client_",
  clientSecret: "cnmcp_cs_",
});
const SECRET_PREFIXES = new Set([PREFIX.access, PREFIX.refresh, PREFIX.code, PREFIX.clientSecret]);

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const CODE_TTL_MS = 10 * MIN;
const ACCESS_TTL_MS = 60 * MIN;
const REFRESH_TTL_MS = 30 * DAY;
// One consent lasts 90 days (a session's own life), then the member is asked
// again. A refresh token never outlives its grant.
const GRANT_TTL_MS = 90 * DAY;
const CONSENT_TTL_MS = 15 * MIN;
// A registration nobody has used within a day is pruned (on a registration
// request, never on a timer: CLAUDE.md rule 12).
const UNUSED_CLIENT_TTL_MS = DAY;

const AUTH_METHODS = Object.freeze(["none", "client_secret_post", "client_secret_basic"]);
const GRANT_TYPES = Object.freeze(["authorization_code", "refresh_token"]);
const CLIENT_NAME_MAX = 100;
const MAX_REDIRECT_URIS = 4;
const STATE_MAX = 1024;
const RESUME_MAX = 2048;

const trimSlash = (s) => String(s == null ? "" : s).replace(/\/+$/, "");
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// --- secrets ---------------------------------------------------------------

/** 32 random bytes, base64url, behind a known prefix (rule 3). */
function mintSecret(prefix) {
  if (!SECRET_PREFIXES.has(prefix)) throw new Error("mintSecret: unknown prefix");
  return prefix + crypto.randomBytes(32).toString("base64url");
}
/** A client id: public, so 16 bytes is plenty; prefixed so it reads as ours. */
function mintClientId() {
  return PREFIX.client + crypto.randomBytes(16).toString("base64url");
}
/** What is stored in place of a secret. */
function hashSecret(s) {
  return crypto.createHash("sha256").update(String(s == null ? "" : s)).digest("hex");
}
/** Constant-time equality for two strings (false on any length mismatch). */
function safeEqual(a, b) {
  const x = Buffer.from(String(a == null ? "" : a));
  const y = Buffer.from(String(b == null ? "" : b));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
/** Is this the shape of an access token we minted? Junk never reaches the database. */
function looksLike(kind, tok) {
  const p = PREFIX[kind];
  return Boolean(p) && typeof tok === "string" &&
    new RegExp(`^${p}[A-Za-z0-9_-]{43}$`).test(tok);
}

// --- PKCE (rule 2) ----------------------------------------------------------

// RFC 7636 §4.1: 43 to 128 unreserved characters.
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
// base64url of a sha256: exactly 43 characters, no padding.
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

function pkceS256Ok(verifier, challenge) {
  if (typeof verifier !== "string" || !VERIFIER_RE.test(verifier)) return false;
  if (typeof challenge !== "string" || !CHALLENGE_RE.test(challenge)) return false;
  const want = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  return safeEqual(want, challenge);
}

// --- redirects and scopes -----------------------------------------------------

/** Rule 1: `includes` is ===, so case, slashes, queries and fragments all miss. */
function redirectAllowed(uri) {
  return typeof uri === "string" && REDIRECT_URIS.includes(uri);
}

/** "reports private_comps" -> { ok, scopes } in canonical order; unknown is refused. */
function parseScope(raw) {
  const words = String(raw == null ? "" : raw).split(/\s+/).filter(Boolean);
  if (words.some((w) => !SCOPES.includes(w))) return { ok: false, scopes: [] };
  const set = new Set([DEFAULT_SCOPE, ...words]);
  return { ok: true, scopes: SCOPES.filter((s) => set.has(s)) };
}
/** The stored scope string for a grant: `reports`, plus `private_comps` when ticked. */
function grantScope(privateComps) {
  return privateComps ? "reports private_comps" : "reports";
}
function hasScope(scopeString, scope) {
  return String(scopeString || "").split(/\s+/).includes(scope);
}

/** Registrant text, shown escaped: no control or bidi-override characters, capped. */
function cleanClientName(s) {
  return String(s == null ? "" : s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CLIENT_NAME_MAX);
}

// --- dynamic client registration (RFC 7591) ----------------------------------

/**
 * Is this registration acceptable? Returns { ok, error, description, value }.
 * `value` is what may be stored: { redirectUris, clientName, authMethod }.
 */
function validateRegistration(body) {
  const no = (error, description) => ({ ok: false, error, description });
  if (!isObj(body)) return no("invalid_client_metadata", "The registration must be a JSON object.");
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0) {
    return no("invalid_redirect_uri", "redirect_uris is required.");
  }
  if (uris.length > MAX_REDIRECT_URIS) return no("invalid_redirect_uri", "Too many redirect_uris.");
  for (const u of uris) {
    if (!redirectAllowed(u)) {
      return no("invalid_redirect_uri", "Only Claude's own callback may be registered here.");
    }
  }
  // RFC 7591 §2: absent means client_secret_basic.
  const authMethod = body.token_endpoint_auth_method == null
    ? "client_secret_basic" : body.token_endpoint_auth_method;
  if (!AUTH_METHODS.includes(authMethod)) {
    return no("invalid_client_metadata", "Unsupported token_endpoint_auth_method.");
  }
  if (body.grant_types != null) {
    if (!Array.isArray(body.grant_types) || !body.grant_types.length ||
        body.grant_types.some((g) => !GRANT_TYPES.includes(g))) {
      return no("invalid_client_metadata", "Unsupported grant_types.");
    }
  }
  if (body.response_types != null) {
    if (!Array.isArray(body.response_types) || !body.response_types.length ||
        body.response_types.some((r) => r !== "code")) {
      return no("invalid_client_metadata", "Unsupported response_types.");
    }
  }
  if (body.scope != null && !parseScope(body.scope).ok) {
    return no("invalid_client_metadata", "Unsupported scope.");
  }
  return {
    ok: true,
    value: {
      redirectUris: [...new Set(uris)],
      clientName: cleanClientName(body.client_name),
      authMethod,
    },
  };
}

// --- the authorization request ------------------------------------------------

/**
 * A URLSearchParams as one value per name, plus the names that were repeated
 * (RFC 6749 §3.1: a parameter must not appear more than once).
 */
function readParams(searchParams) {
  const params = {};
  const repeated = [];
  for (const [k, v] of searchParams) {
    if (Object.prototype.hasOwnProperty.call(params, k)) { if (!repeated.includes(k)) repeated.push(k); continue; }
    params[k] = v;
  }
  return { params, repeated };
}

/**
 * Is this authorization request acceptable?
 *   { ok: true, value }                     go on (sign-in, entitlement, consent)
 *   { ok: false, fatal: true, ... }         render an error page, NEVER redirect
 *                                           (RFC 6749 §4.1.2.1: the client or the
 *                                           redirect cannot be trusted)
 *   { ok: false, fatal: false, ... }        redirect back with `error`
 * @param {object} params    one value per name (readParams)
 * @param {object} opts      { client: the mcp_clients row or null, resource:
 *                             the one resource served, repeated: names seen twice }
 */
function validateAuthorize(params, { client, resource, repeated } = {}) {
  const p = isObj(params) ? params : {};
  const twice = new Set(Array.isArray(repeated) ? repeated : []);
  const fatal = (error, description) => ({ ok: false, fatal: true, error, description });
  const clientId = typeof p.client_id === "string" ? p.client_id : "";
  if (!clientId || twice.has("client_id")) return fatal("invalid_request", "client_id is missing.");
  if (!client || client.client_id !== clientId) return fatal("invalid_client", "This app is not registered.");
  const redirectUri = typeof p.redirect_uri === "string" ? p.redirect_uri : "";
  if (!redirectUri || twice.has("redirect_uri")) return fatal("invalid_request", "redirect_uri is missing.");
  const registered = Array.isArray(client.redirect_uris) ? client.redirect_uris : [];
  if (!redirectAllowed(redirectUri) || !registered.includes(redirectUri)) {
    return fatal("invalid_request", "redirect_uri is not registered for this app.");
  }
  // From here the redirect is Claude's own, so errors go back to it.
  const rawState = typeof p.state === "string" ? p.state : "";
  const stateOk = rawState.length <= STATE_MAX && !twice.has("state");
  const state = stateOk ? rawState : "";
  const back = (error, description) => ({ ok: false, fatal: false, error, description, redirectUri, state });
  if (!stateOk) return back("invalid_request", "state is too long or repeated.");
  if (twice.size) return back("invalid_request", "A parameter was repeated.");
  if (p.response_type !== "code") return back("unsupported_response_type", "Only response_type=code is supported.");
  if (p.code_challenge_method !== "S256") return back("invalid_request", "PKCE with S256 is required.");
  if (typeof p.code_challenge !== "string" || !CHALLENGE_RE.test(p.code_challenge)) {
    return back("invalid_request", "code_challenge is missing or malformed.");
  }
  const scope = parseScope(p.scope);
  if (!scope.ok) return back("invalid_scope", "Unknown scope.");
  const want = trimSlash(resource);
  if (p.resource != null && p.resource !== "" && trimSlash(p.resource) !== want) {
    return back("invalid_target", "Unknown resource.");
  }
  return {
    ok: true,
    value: {
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: p.code_challenge,
      code_challenge_method: "S256",
      response_type: "code",
      scope: scope.scopes.join(" "),
      state,
      resource: want,
    },
  };
}

/** Where an authorization answer is sent: the code (or error), state and iss. */
function authorizeRedirectUrl({ redirectUri, code, error, description, state, iss }) {
  const q = new URLSearchParams();
  if (code) q.set("code", code);
  if (error) {
    q.set("error", error);
    if (description) q.set("error_description", description);
  }
  if (state) q.set("state", state);
  if (iss) q.set("iss", trimSlash(iss));
  return `${redirectUri}?${q.toString()}`;
}

// --- the consent form's csrf (rule 4) ----------------------------------------

function consentMessage({ sessionHash, clientId, redirectUri, codeChallenge, expiresAt }) {
  // Each field encoded, so a colon inside one (the redirect has two) cannot
  // shift a boundary.
  return "mcp-consent:" + [sessionHash, clientId, redirectUri, codeChallenge, expiresAt]
    .map((v) => encodeURIComponent(String(v == null ? "" : v))).join(":");
}
function macOf(fields, secret) {
  return crypto.createHmac("sha256", String(secret))
    // Domain-separated ("mcp-consent:"), so no other use of the key can mint one.
    .update(consentMessage(fields))
    .digest("base64url");
}

/** A csrf value for one session's one authorization request. Stores nothing. */
function consentMac({ sessionHash, clientId, redirectUri, codeChallenge, secret, now, ttlMs }) {
  if (!sessionHash || !clientId || !redirectUri || !codeChallenge || !secret) return "";
  const expiresAt = Number(now) + (Number(ttlMs) > 0 ? Number(ttlMs) : CONSENT_TTL_MS);
  if (!Number.isFinite(expiresAt)) return "";
  return `${expiresAt.toString(36)}.${macOf({ sessionHash, clientId, redirectUri, codeChallenge, expiresAt }, secret)}`;
}

/** Was this csrf minted for THIS session and THIS request, and is it still live? */
function checkConsentMac(token, { sessionHash, clientId, redirectUri, codeChallenge, secret, now }) {
  if (!sessionHash || !clientId || !redirectUri || !codeChallenge || !secret) return false;
  const m = /^([0-9a-z]{1,12})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ""));
  if (!m) return false;
  const expiresAt = parseInt(m[1], 36);
  if (!Number.isFinite(expiresAt) || expiresAt < Number(now)) return false;
  // Never further out than one life: only this file mints them.
  if (expiresAt > Number(now) + CONSENT_TTL_MS) return false;
  return safeEqual(macOf({ sessionHash, clientId, redirectUri, codeChallenge, expiresAt }, secret), m[2]);
}

/**
 * Did the consent POST come from our own page? Origin when the browser sent
 * one, else the Referer's origin; neither is a refusal. A localhost Host is
 * also its own origin (development, where SITE_URL is the Render default).
 */
function consentOriginOk({ origin, referer, siteUrl, host }) {
  const allowed = new Set();
  try { allowed.add(new URL(trimSlash(siteUrl)).origin); } catch (_) { /* nothing allowed */ }
  const h = String(host || "");
  if (/^(localhost(:\d+)?|127\.0\.0\.1(:\d+)?)$/.test(h)) allowed.add(`http://${h}`);
  const o = typeof origin === "string" ? origin.trim() : "";
  if (o) return o !== "null" && allowed.has(o);
  if (typeof referer === "string" && referer) {
    try { return allowed.has(new URL(referer).origin); } catch (_) { return false; }
  }
  return false;
}

/** May an MCP request carrying this Origin be answered? Absent is server to server. */
function mcpOriginAllowed(origin, siteUrl) {
  if (origin == null || origin === "") return true;
  let own = "";
  try { own = new URL(trimSlash(siteUrl)).origin; } catch (_) { /* only Claude's */ }
  return CLAUDE_ORIGINS.includes(origin) || (Boolean(own) && origin === own);
}

// --- the Google sign-in resume (rule 5) ---------------------------------------

/** The path to come back to, or "" when it is anything but our own authorize page. */
function safeResumePath(p) {
  if (typeof p !== "string" || !p || p.length > RESUME_MAX) return "";
  // Printable ASCII only: no CR/LF, no control characters, no spaces that a
  // header could fold on. No backslash, which some parsers read as a slash.
  if (!/^[\x21-\x7e]+$/.test(p) || p.includes("\\")) return "";
  if (!p.startsWith("/oauth/authorize?")) return "";
  if (p.includes("#")) return "";
  return p;
}

// --- bearer and client credentials --------------------------------------------

/** The token in `Authorization: Bearer <tok>`, or "". Never a cookie, never a URL. */
function bearerFrom(headers) {
  const raw = headers && headers.authorization;
  if (typeof raw !== "string") return "";
  const m = /^Bearer +([A-Za-z0-9._~+/-]+=*)\s*$/i.exec(raw.trim());
  return m ? m[1] : "";
}

/** client_secret_basic (RFC 6749 §2.3.1): form-encoded id and secret, base64. */
function parseBasicAuth(header) {
  const m = /^Basic +([A-Za-z0-9+/=]+)\s*$/i.exec(String(header || "").trim());
  if (!m) return null;
  const text = Buffer.from(m[1], "base64").toString("utf8");
  const i = text.indexOf(":");
  if (i < 0) return null;
  try {
    const dec = (s) => decodeURIComponent(s.replace(/\+/g, " "));
    return { clientId: dec(text.slice(0, i)), clientSecret: dec(text.slice(i + 1)) };
  } catch (_) { return null; }
}

// --- metadata and answers ----------------------------------------------------------

/** RFC 9728, served at /.well-known/oauth-protected-resource[/mcp]. */
function protectedResourceMetadata(siteUrl) {
  const site = trimSlash(siteUrl);
  return {
    resource: `${site}/mcp`,
    authorization_servers: [site],
    scopes_supported: SCOPES.slice(),
    bearer_methods_supported: ["header"],
    resource_name: "CompNinja",
  };
}

/** RFC 8414, served at /.well-known/oauth-authorization-server. */
function authorizationServerMetadata(siteUrl) {
  const site = trimSlash(siteUrl);
  return {
    issuer: site,
    authorization_endpoint: `${site}/oauth/authorize`,
    token_endpoint: `${site}/oauth/token`,
    registration_endpoint: `${site}/oauth/register`,
    revocation_endpoint: `${site}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: GRANT_TYPES.slice(),
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: AUTH_METHODS.slice(),
    revocation_endpoint_auth_methods_supported: AUTH_METHODS.slice(),
    scopes_supported: SCOPES.slice(),
    authorization_response_iss_parameter_supported: true,
  };
}

/** The 401's header. `error` only when a token was presented (RFC 6750 §3.1). */
function wwwAuthenticate({ siteUrl, invalidToken } = {}) {
  const site = trimSlash(siteUrl);
  let h = `Bearer resource_metadata="${site}/.well-known/oauth-protected-resource/mcp"`;
  if (invalidToken) h += `, error="invalid_token", error_description="The access token is missing, expired or revoked."`;
  return h;
}

/** The token endpoint's success body. `expiresInSec` when the grant ends sooner than an hour. */
function tokenResponse({ accessToken, refreshToken, scope, expiresInSec }) {
  const life = Number(expiresInSec) > 0 ? Math.round(Number(expiresInSec)) : Math.round(ACCESS_TTL_MS / 1000);
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: life,
    refresh_token: refreshToken,
    scope,
  };
}

module.exports = {
  REDIRECT_URIS, CLAUDE_ORIGINS, SCOPES, DEFAULT_SCOPE, PREFIX, AUTH_METHODS, GRANT_TYPES,
  CODE_TTL_MS, ACCESS_TTL_MS, REFRESH_TTL_MS, GRANT_TTL_MS, CONSENT_TTL_MS, UNUSED_CLIENT_TTL_MS,
  CLIENT_NAME_MAX, STATE_MAX, RESUME_MAX,
  mintSecret, mintClientId, hashSecret, safeEqual, looksLike,
  pkceS256Ok, redirectAllowed, parseScope, grantScope, hasScope, cleanClientName,
  validateRegistration, readParams, validateAuthorize, authorizeRedirectUrl,
  consentMac, checkConsentMac, consentOriginOk, mcpOriginAllowed,
  safeResumePath, bearerFrom, parseBasicAuth,
  protectedResourceMetadata, authorizationServerMetadata, wwwAuthenticate, tokenResponse,
};
