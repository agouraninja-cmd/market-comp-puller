"use strict";
// ---------------------------------------------------------------------------
// The pages a member sees while connecting Claude to CompNinja (2026-12-03;
// plan docs/superpowers/plans/2026-12-03-mcp-connector.md §3, step 5):
// sign in, "this is part of Pro", the consent page itself, and an error page.
//
// PURE: strings in, one HTML document out. server.js decides which page is
// shown and hands in everything on it.
//
// Rules:
//   1. STANDALONE. Not marketShell, no rail, no instant-nav script, never a
//      rail tab, never prerendered or built ahead: a page that hands out
//      access must not exist anywhere but in front of the person deciding.
//   2. Everything that came from a request or a registrant is escaped,
//      attribute values included. The app's name is the registrant's own
//      words and is shown as such, beside the host it returns to, which this
//      site checked (mcp-oauth.js rule 1).
//   3. The only scripts are the password sign-in (a same-origin fetch of
//      POST /api/account/login, then a reload) and "Not you? Sign out".
//      Neither writes anything but the session cookie the account routes
//      already own.
//   4. The words: every figure Claude gets is an automated estimate, not an
//      appraisal; the member's own comps leave only if they tick the box,
//      which ships unticked; and they leave for Anthropic, named.
// ---------------------------------------------------------------------------

const { THEME_TOKENS } = require("./theme.js");

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// The site's tokens, light and dark by the visitor's own setting (this page
// has no theme switch to read). Only the handful the page uses.
const USED = ["paper", "card", "edge", "line", "ink", "ink-body", "ink-3", "red", "red-fill", "red-fill-hover",
  "wash", "err-text", "err-bg", "err-rule", "warn-text", "warn-bg", "warn-rule"];
function tokenDecl(key) {
  return USED.map((n) => `--${n}:${THEME_TOKENS[n][key]}`).join(";");
}

const CSS =
  `:root{${tokenDecl("light")}}` +
  `@media (prefers-color-scheme:dark){:root{${tokenDecl("dark")};color-scheme:dark}}` +
  "*{box-sizing:border-box}" +
  "body{margin:0;background:var(--paper);color:var(--ink-body);font:16px/1.5 Inter,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
  "main{max-width:480px;margin:0 auto;padding:40px 16px 56px}" +
  ".brand{font-weight:700;font-size:20px;color:var(--red);letter-spacing:-.01em;margin:0 0 20px;text-decoration:none;display:inline-block}" +
  ".card{background:var(--card);border:1px solid var(--edge);border-radius:12px;padding:24px}" +
  "h1{font-size:22px;line-height:1.25;color:var(--ink);margin:0 0 12px;font-weight:600}" +
  "p{margin:0 0 12px}" +
  ".muted{color:var(--ink-3);font-size:14px}" +
  "ul{margin:0 0 16px;padding-left:20px}li{margin:0 0 6px}" +
  "label{display:block;font-size:14px;color:var(--ink);margin:12px 0 4px;font-weight:500}" +
  "input[type=email],input[type=password]{width:100%;padding:10px 12px;border:1px solid var(--edge);border-radius:8px;background:var(--card);color:var(--ink);font:inherit}" +
  ".check{display:flex;gap:10px;align-items:flex-start;background:var(--wash);border:1px solid var(--line);border-radius:8px;padding:12px;margin:0 0 16px;font-weight:400;color:var(--ink-body)}" +
  ".check input{margin-top:4px;flex:none}" +
  ".row{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}" +
  ".btn{display:inline-flex;align-items:center;justify-content:center;min-height:42px;padding:0 18px;border-radius:8px;font:inherit;font-weight:600;font-size:15px;cursor:pointer;text-decoration:none;border:1px solid var(--edge);background:var(--card);color:var(--ink)}" +
  ".btn.primary{background:var(--red-fill);border-color:var(--red-fill);color:#fff}" +
  ".btn.primary:hover{background:var(--red-fill-hover)}" +
  ".btn:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid var(--red);outline-offset:2px}" +
  ".who{font-size:14px;color:var(--ink-3);margin:0 0 16px}" +
  ".who a,.muted a{color:var(--red)}" +
  ".note{background:var(--warn-bg);border:1px solid var(--warn-rule);color:var(--warn-text);border-radius:8px;padding:10px 12px;font-size:14px;margin:0 0 16px}" +
  ".msg{color:var(--err-text);font-size:14px;min-height:20px;margin:8px 0 0}" +
  ".or{text-align:center;color:var(--ink-3);font-size:13px;margin:16px 0}" +
  "footer{margin-top:20px;font-size:13px;color:var(--ink-3)}";

const FONT =
  `<link rel="preconnect" href="https://fonts.googleapis.com"/>` +
  `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>` +
  `<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet"/>`;

// Said on every page a member reads while deciding (rule 4).
const ESTIMATE_LINE = "CompNinja's figures are automated estimates, not appraisals.";

function pageShell({ title, body, script }) {
  return "<!doctype html>\n" +
    `<html lang="en"><head><meta charset="utf-8"/>` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"/>` +
    `<meta name="robots" content="noindex,nofollow"/>` +
    `<title>${esc(title)} · CompNinja</title>${FONT}<style>${CSS}</style></head>` +
    `<body><main><a class="brand" href="/">CompNinja</a>${body}` +
    `<footer>${esc(ESTIMATE_LINE)}</footer>` +
    `</main>${script ? `<script>${script}</script>` : ""}</body></html>`;
}

// --- sign in ------------------------------------------------------------------

// Rule 3. textContent only, so an error sentence from the server is text.
const SIGNIN_JS =
  "(function(){var f=document.getElementById('signin');if(!f)return;var m=document.getElementById('msg');" +
  "f.addEventListener('submit',function(e){e.preventDefault();m.textContent='';var b=f.querySelector('button');b.disabled=true;" +
  "fetch('/api/account/login',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'}," +
  "body:JSON.stringify({email:f.elements.email.value,password:f.elements.password.value})})" +
  ".then(function(r){return r.json().catch(function(){return {};}).then(function(j){" +
  "if(r.ok){location.reload();return;}m.textContent=(j&&j.error)||'Sign-in failed. Please try again.';b.disabled=false;});})" +
  ".catch(function(){m.textContent='Could not reach CompNinja. Please try again.';b.disabled=false;});});})();";

/**
 * @param {object} o
 * @param {string} o.googleHref  "/auth/google?next=..." or "" (Google off, or no safe resume)
 */
function renderSignInPage({ googleHref } = {}) {
  const google = googleHref
    ? `<div class="or">or</div><a class="btn" style="width:100%" href="${esc(googleHref)}">Continue with Google</a>`
    : "";
  const body =
    `<div class="card"><h1>Sign in to connect Claude</h1>` +
    `<p>Claude is asking to use your CompNinja account. Sign in first, then you will see exactly what it may do and decide.</p>` +
    `<form id="signin" method="post" action="/api/account/login" novalidate>` +
    `<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required/>` +
    `<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required/>` +
    `<div class="row"><button class="btn primary" type="submit" style="width:100%">Sign in</button></div>` +
    `<p class="msg" id="msg" role="alert"></p></form>${google}` +
    `<p class="muted" style="margin-top:16px">No account yet? <a href="/?auth=signup">Create one</a>, then connect again from Claude.</p>` +
    `</div>`;
  return pageShell({ title: "Sign in to connect Claude", body, script: SIGNIN_JS });
}

// --- not entitled ---------------------------------------------------------------

/**
 * @param {object} o
 * @param {string} o.email         who is signed in
 * @param {string} o.cancelHref    the access_denied redirect back to Claude
 * @param {boolean} o.unconfirmed  the account has not confirmed its address
 */
function renderNotEntitledPage({ email, cancelHref, unconfirmed } = {}) {
  const confirm = unconfirmed
    ? `<p class="note">If your firm pays for your seat, confirm your email address first: your firm's seat counts once it is confirmed. Look for the link we sent when you signed up, or open CompNinja to send it again.</p>`
    : "";
  const body =
    `<div class="card"><h1>Connecting Claude is part of Pro</h1>` +
    `<p class="who">Signed in as ${esc(email)}</p>` +
    `<p>Claude can run comp reports and read your saved reports once your account is on Pro.</p>${confirm}` +
    `<div class="row"><a class="btn primary" href="/pricing">See plans</a>` +
    (cancelHref ? `<a class="btn" href="${esc(cancelHref)}">Cancel</a>` : "") +
    `</div></div>`;
  return pageShell({ title: "Connecting Claude is part of Pro", body });
}

// --- consent ------------------------------------------------------------------------

const SIGNOUT_JS =
  "(function(){var a=document.getElementById('signout');if(!a)return;a.addEventListener('click',function(e){e.preventDefault();" +
  "fetch('/api/account/logout',{method:'POST',credentials:'same-origin'}).catch(function(){}).then(function(){location.reload();});});})();";

// The hidden fields the POST re-validates, in a fixed order.
const CONSENT_FIELDS = ["response_type", "client_id", "redirect_uri", "code_challenge",
  "code_challenge_method", "state", "scope", "resource", "csrf"];

/**
 * @param {object} o
 * @param {string} o.email        who is signed in
 * @param {string} o.clientName   the registrant's own words (escaped here)
 * @param {string} o.returnHost   the host the answer goes to (checked: claude.ai or claude.com)
 * @param {object} o.fields       the authorize parameters plus csrf
 */
function renderConsentPage({ email, clientName, returnHost, fields } = {}) {
  const f = fields || {};
  const hidden = CONSENT_FIELDS
    .map((k) => `<input type="hidden" name="${k}" value="${esc(f[k] == null ? "" : f[k])}"/>`).join("");
  const name = clientName ? `“${esc(clientName)}”` : "An app that gave no name";
  const body =
    `<div class="card"><h1>Let Claude use your CompNinja account?</h1>` +
    `<p class="who">Signed in as ${esc(email)} · Not you? <a href="#" id="signout">Sign out</a></p>` +
    `<p>${name} is asking, and will return you to <strong>${esc(returnHost)}</strong>.</p>` +
    `<p>If you allow it, Claude can:</p><ul>` +
    `<li>Run comp reports on addresses you name. Each new address is a new search, and there is a daily limit.</li>` +
    `<li>Read your recent searches, your properties and reports shared with you.</li>` +
    `<li>Check a loan against one of your reports. The loan figures are used once and never stored.</li>` +
    `</ul>` +
    `<p class="note">Estimates are automated, not appraisals. They are not a bank evaluation and must not be relied on in place of one.</p>` +
    `<form method="post" action="/oauth/authorize">${hidden}` +
    `<label class="check"><input type="checkbox" name="private_comps" value="1"/>` +
    `<span>Also let Claude read your own comps. They would leave CompNinja for Anthropic, the company that makes Claude.</span></label>` +
    `<div class="row"><button class="btn primary" type="submit" name="decision" value="allow">Allow</button>` +
    `<button class="btn" type="submit" name="decision" value="deny">Cancel</button></div>` +
    `</form>` +
    `<p class="muted" style="margin-top:16px">To disconnect later, remove CompNinja from your connectors in Claude. Resetting your CompNinja password also disconnects it.</p>` +
    `</div>`;
  return pageShell({ title: "Connect Claude", body, script: SIGNOUT_JS });
}

// --- error ----------------------------------------------------------------------------

function renderErrorPage({ title, message } = {}) {
  const body =
    `<div class="card"><h1>${esc(title || "This link cannot be used")}</h1>` +
    `<p>${esc(message || "Go back to Claude and try connecting again.")}</p>` +
    `<div class="row"><a class="btn" href="/">Open CompNinja</a></div></div>`;
  return pageShell({ title: title || "Connect Claude", body });
}

module.exports = {
  esc, CONSENT_FIELDS, ESTIMATE_LINE,
  renderSignInPage, renderNotEntitledPage, renderConsentPage, renderErrorPage,
};
