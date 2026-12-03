// ---------------------------------------------------------------------------
// The Claude connector's protocol and tool shapes (2026-12-03; plan
// docs/superpowers/plans/2026-12-03-mcp-connector.md §2 and §6). server.js
// owns /mcp's I/O (the bearer, the reads, the search, the stream); everything
// here is pure, so the rules below are tested in test/mcp.test.js without a
// server.
//
// What this file holds: JSON-RPC parse and serialize, protocol version
// negotiation, the tool list (input and output schemas, annotations), the
// instructions Claude reads at initialize, the envelope every result rides in
// (finishToolResult), and the shapes a report, a comp, a collateral check and
// a bulk run leave in. Rules a future editor will otherwise break:
//
//   1. Every tool result goes out through finishToolResult, error results
//      included: it stamps the DISCLAIMER and fills report_id, as_of, ref and
//      open_url, and every outputSchema requires the first three. A result
//      that skipped it would be a figure with no "not an appraisal" beside it.
//   2. Nothing here computes a value. The figures are BULK.valueFromReport's,
//      which is VALUATION.valueWithOwnSale's door (CLAUDE.md rule 17); this
//      file only words them. The confidence grade is null whenever the
//      building's own sale is weighed in, at ANY weight (the hero's `led`
//      rule), and the instructions forbid calling an own-sale-led figure a
//      track record. No copy here says "accuracy" (a test scans for it).
//   3. "Verified" comes only from a comp's server-stamped `verified` (rule 8).
//      A source_type of "verified" without the stamp, or one this file does
//      not know, reads "Estimate": a label may under-claim, never over-claim.
//      A source_url leaves only when it is http(s).
//   4. A private comp leaves identified only when the member ticked "include
//      your comps" at consent (the private_comps scope), and only their OWN:
//      a colleague's shared comp is anonymized whatever the scope (plan §8;
//      the colleague never agreed to an AI vendor seeing their deal).
//      egressReport runs AFTER the value is computed, so the figure counts
//      every comp the member's own screen counts and only the rows change.
//   5. Progress says a phase and counts, never a comp, a price or an address.
//   6. Copy never says "Workspace", "Vault" or "Watchlist", and never says we
//      are a broker or an appraiser.
//   7. ⚠ mirrors of index.html, held together by test/mcp.test.js, which
//      reads the page: SOURCE_LABELS (SOURCE_TIERS' labels), DEFAULT_LOOKBACK
//      (RECOMMENDED_LOOKBACK), CONFIDENCE_TAGS and confidenceSentence (the
//      hero's own). Change one side and the test fails until the other moves.
// ---------------------------------------------------------------------------
"use strict";

const VALUATION = require("./valuation.js");
const BLEND = require("./blend-comps.js");
const VAULT = require("./broker-vault.js");

// --- protocol --------------------------------------------------------------

// Newest first. Checked against the spec current on 2026-12-03.
const PROTOCOL_VERSIONS = Object.freeze(["2025-11-25", "2025-06-18", "2025-03-26"]);
const LATEST_PROTOCOL_VERSION = PROTOCOL_VERSIONS[0];
// A request with no MCP-Protocol-Version header is read as this one, as the
// spec says: the header did not exist before 2025-06-18.
const HEADERLESS_PROTOCOL_VERSION = "2025-03-26";

const SERVER_INFO = Object.freeze({
  name: "compninja",
  title: "CompNinja",
  version: String(require("./package.json").version || "1.0.0"),
});

const ERR = Object.freeze({
  PARSE: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602,
});

// The request methods /mcp answers. Notifications (initialized, cancelled,
// anything else) are accepted with a 202 and no body.
const METHODS = Object.freeze(["initialize", "ping", "tools/list", "tools/call"]);

const isRpcId = (v) => typeof v === "string" || (typeof v === "number" && Number.isInteger(v));

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: isRpcId(id) ? id : null, error: { code, message } };
}

// One POST body, read. Returns one of:
//   { kind: "error", status, response }       answer it as it stands
//   { kind: "notification", method, params }  202, no body
//   { kind: "response" }                      a reply to a request (we send none): 202
//   { kind: "request", id, method, params }
// An array is refused (batching left the spec in 2025-06-18), and so is a null
// id, which MCP forbids though JSON-RPC allows it.
function parseMessage(text) {
  let msg;
  try {
    msg = JSON.parse(String(text == null ? "" : text));
  } catch (_) {
    return { kind: "error", status: 400, response: rpcError(null, ERR.PARSE, "Parse error") };
  }
  const invalid = (why) => ({
    kind: "error", status: 400,
    response: rpcError(msg && typeof msg === "object" ? msg.id : null, ERR.INVALID_REQUEST, why || "Invalid Request"),
  });
  if (Array.isArray(msg)) return invalid("Batched requests are not supported.");
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return invalid();
  const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
  if (typeof msg.method !== "string" || !msg.method) {
    if (hasId && ("result" in msg || "error" in msg)) return { kind: "response" };
    return invalid();
  }
  const params = msg.params === undefined ? {} : msg.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return invalid("params must be an object.");
  if (!hasId) return { kind: "notification", method: msg.method, params };
  if (!isRpcId(msg.id)) return invalid("id must be a string or an integer.");
  return { kind: "request", id: msg.id, method: msg.method, params };
}

// The MCP-Protocol-Version header on a request. Absent is the oldest version
// (the spec's rule); present and unknown is a 400.
function protocolVersionFromHeader(value) {
  const v = value == null ? "" : String(value).trim();
  if (!v) return { ok: true, version: HEADERLESS_PROTOCOL_VERSION };
  return PROTOCOL_VERSIONS.includes(v) ? { ok: true, version: v } : { ok: false, version: null };
}

// initialize echoes a version it supports, else answers with the newest and
// lets the client decide whether to go on.
function negotiateProtocolVersion(asked) {
  return PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL_VERSION;
}

// --- the words every answer carries --------------------------------------

const DISCLAIMER = "Automated estimate by CompNinja from public records, listings, news and any of your own comps shown. "
  + "It is not an appraisal and not a bank evaluation, and must not be relied on in place of one.";

// The Collateral Check's pinned words (report-and-valuation.md).
const PRESCREEN = "a pre-screen against an automated estimate, not an appraisal and not a bank evaluation";

const INSTRUCTIONS = [
  "CompNinja values commercial real estate (and homes) from recent comparable sales and leases that it finds by web search, "
    + "and keeps the member's own reports, saved properties and bulk runs.",
  "Every figure these tools return is an automated estimate, not an appraisal and not a bank evaluation. "
    + "Whenever you state a value, a range or a loan-to-value from them, quote the disclaimer field that comes with it.",
  "Call a comp verified only when its source field reads \"Verified\". Public record, Listing, News and Estimate mean what they say, "
    + "and \"Your comp\" is one of the member's own deals.",
  "When value.basis is comps_and_own_sale or own_sale, the value starts from the building's own recent sale. "
    + "That such a value lands near that sale price says nothing about how close CompNinja's estimates land in general: "
    + "never present it as a track record or a measure of how good the estimates are.",
  "Each run_comp_report on an address CompNinja has not searched recently is a billed web search that takes about a minute. "
    + "Look in list_reports and use get_report first. If run_comp_report answers status \"running\", call it again with the same inputs: "
    + "it joins the search in progress at no extra cost.",
  "collateral_check reads a loan against a report's own range. It is " + PRESCREEN
    + ": it helps decide whether to order an appraisal and never stands in for one.",
  "CompNinja connects people with local brokers; it is not a broker or an appraiser itself.",
].join("\n\n");

function initializeResult(params) {
  return {
    protocolVersion: negotiateProtocolVersion(params && params.protocolVersion),
    capabilities: { tools: { listChanged: false } },
    serverInfo: { ...SERVER_INFO },
    instructions: INSTRUCTIONS,
  };
}

// --- ⚠ mirrors of index.html ------------------------------------------------

// ⚠ index.html's SOURCE_TIERS labels (the comp table's badges). Read by name
// only after VALUATION.tierOf, which owns the vocabulary.
const SOURCE_LABELS = Object.freeze({
  verified: "Verified",
  public_record: "Public record",
  listing: "Listing",
  news: "News",
  estimate: "Estimate",
  user: "Added by you",
  broker_vault: "Your comp",
});

// ⚠ index.html's RECOMMENDED_LOOKBACK: the window a report runs at when the
// caller names none, so a report run from Claude and one run from the page
// search the same months (and share a cache entry).
const DEFAULT_LOOKBACK = Object.freeze({ Industrial: 24, Office: 24, Retail: 12, Multifamily: 6, Land: 24, Residential: 6 });

// ⚠ index.html's CONFIDENCE_TAGS and confidenceSentence (the hero's grade).
const CONFIDENCE_TAGS = Object.freeze({ high: "Higher confidence", medium: "Medium confidence", low: "Low confidence" });
function confidenceSentence(g) {
  const miles = (d) => `${Math.round(d)} mile${Math.round(d) === 1 ? "" : "s"}`;
  if (g.reason === "closings") {
    return "Most of the weight is on closed sales from public records, broker-verified deals or the news"
      + (g.distMed !== null ? `, a median of ${miles(g.distMed)} away.` : ".");
  }
  if (g.reason === "mixed") {
    return g.closedShare >= 0.5 && g.askShare < 0.25 && g.distMed !== null
      ? `The closed sales behind it sit a median of ${miles(g.distMed)} away, so read the range as a guide.`
      : "Closed sales carry only part of the weight; the rest is listings or estimates, so read the range as a guide.";
  }
  const why = g.reason === "few" ? "Fewer than three priced sale comps back this figure."
    : g.reason === "asking" ? "Most of the weight is on asking prices, not closed sales."
    : g.reason === "no_closings" ? "None of these comps is a closed sale confirmed by public records, a broker or the news."
    : g.reason === "far" ? `The comps sit a median of ${miles(g.distMed)} away.`
    : "The evidence behind this figure is thin.";
  return why + " Get an appraisal before relying on it.";
}

// --- the tools ---------------------------------------------------------------

const PROPERTY_TYPES = Object.freeze(VAULT.PROPERTY_TYPES.slice());

// Every result's envelope. Required on every output schema (rule 1).
const ENVELOPE_PROPERTIES = Object.freeze({
  disclaimer: { type: "string", description: "Quote this whenever a figure from this result is stated." },
  report_id: { type: ["string", "null"], description: "CompNinja's id for the property and type (a hash, never the address)." },
  as_of: { type: "string", description: "The date the figures are valued at (ISO 8601)." },
  ref: { type: ["string", "null"], description: "A handle for get_report: recent:, property:, share: or bulk:." },
  open_url: { type: ["string", "null"], description: "Where the member opens this on compninja.co (needs their sign-in)." },
  error: { type: "string", description: "Present on an error result: one plain sentence to tell the member." },
});
const ENVELOPE_REQUIRED = Object.freeze(["disclaimer", "report_id", "as_of"]);

function outputSchema(properties) {
  return {
    type: "object",
    properties: { ...ENVELOPE_PROPERTIES, ...properties },
    required: ENVELOPE_REQUIRED.slice(),
  };
}

const NULLABLE_OBJECT = { type: ["object", "null"] };
const NULLABLE_NUMBER = { type: ["number", "null"] };
const NULLABLE_STRING = { type: ["string", "null"] };

const REPORT_OUTPUT = {
  status: { type: "string", enum: ["done", "running"] },
  address: { type: "string" },
  property_type: { type: "string" },
  transaction_focus: { type: "string" },
  lookback_months: NULLABLE_NUMBER,
  value: { ...NULLABLE_OBJECT, description: "low, likely, high (dollars), currency, basis, psf_low/psf_likely/psf_high, size_sqft, size_source." },
  value_reason: { ...NULLABLE_STRING, description: "Why there is no dollar value: leases_only, net_lease_needs_noi, no_size or no_sale_comps." },
  cap_rate_band: { ...NULLABLE_OBJECT, description: "Net lease: the comps' cap rates (percent), low / likely / high." },
  comps_only: { ...NULLABLE_OBJECT, description: "What the comps alone say, when the building's own sale is weighed in." },
  own_sale: NULLABLE_OBJECT,
  confidence: { ...NULLABLE_OBJECT, description: "level, label, reason, sentence; null when the building's own sale is weighed in." },
  market_summary: NULLABLE_STRING,
  market_trend: NULLABLE_STRING,
  value_drivers: { type: "array", items: { type: "string" } },
  comps: { type: "array", items: { type: "object" } },
  comps_total: { type: "number" },
  private: NULLABLE_OBJECT,
  served_from_cache: { type: "boolean" },
  note: NULLABLE_STRING,
  retry_after_seconds: { type: "number" },
  message: { type: "string" },
};

const TOOL_DEFS = [
  {
    name: "run_comp_report",
    title: "Run a comp report",
    description: "Run a CompNinja comp report on one building: recent comparable sales and leases found by web search, "
      + "a value range (Low, Likely, High) and the comps behind it, each with its source. "
      + "An address CompNinja has not searched recently is a billed web search that takes about a minute; one searched lately "
      + "comes back at once at no cost. For a report the member already has, use list_reports and get_report instead. "
      + "If the answer is status \"running\", call again with the same inputs: it joins the search in progress at no extra cost. "
      + "Every figure is an automated estimate, not an appraisal.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["address", "property_type"],
      properties: {
        address: {
          type: "string", minLength: 8, maxLength: 200,
          description: "One building's street address WITH city and state, e.g. '1200 W Industrial Blvd, Dallas, TX 75212'. No unit numbers.",
        },
        property_type: { type: "string", enum: PROPERTY_TYPES.slice() },
        transaction_focus: { type: "string", enum: ["both", "sales", "leases"], default: "both" },
        lookback_months: {
          type: "integer", minimum: 1, maximum: 120,
          description: "Omit for the type's recommended window (the report page's).",
        },
        building_sf: { type: "number", exclusiveMinimum: 0, maximum: 20000000 },
        asking_price: {
          type: "number", exclusiveMinimum: 0,
          description: "Weights comps of a similar price. Never sent to the search.",
        },
        market_note: { type: "string", maxLength: 200, description: "A note for the search, e.g. 'within 2 miles' or 'Class A only'." },
        details: {
          type: "object", additionalProperties: { type: ["string", "number"] },
          description: "Per-type facts (e.g. clear_height, dock_doors, building_class, units, lot_acres); other keys are dropped.",
        },
      },
    },
    outputSchema: outputSchema(REPORT_OUTPUT),
    annotations: { title: "Run a comp report", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "get_report",
    title: "Open a report",
    description: "Open a report the member already has, by its ref (recent:…, property:…, share:… or bulk:…, from list_reports "
      + "or an earlier result). Runs no search and costs nothing. The value is read from the report as it was searched: edits the "
      + "member made on the page (comps excluded or added) are not applied. A bulk: ref answers the run's status and one row per address.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["ref"],
      properties: { ref: { type: "string", minLength: 5, maxLength: 120 } },
    },
    outputSchema: outputSchema({
      ...REPORT_OUTPUT,
      kind: { type: "string", enum: ["report", "bulk"] },
      bulk: NULLABLE_OBJECT,
    }),
    annotations: { title: "Open a report", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_reports",
    title: "List reports",
    description: "List the member's reports: recent searches, saved properties, reports shared with them, reports they shared, "
      + "and bulk runs. Returns refs and one-line summaries to open with get_report; no report contents.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        source: { type: "string", enum: ["recent", "properties", "shared_with_me", "my_shares", "bulk", "all"], default: "all" },
        query: { type: "string", maxLength: 120, description: "Only items whose address contains this text." },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
    },
    outputSchema: outputSchema({
      items: { type: "array", items: { type: "object" } },
      unavailable: { type: "array", items: { type: "string" } },
    }),
    annotations: { title: "List reports", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_my_comps",
    title: "List my comps",
    description: "List the member's own private comps (deals they keep in CompNinja), newest first, optionally by market "
      + "('City, ST'), property type, sale or lease, and months back. Only their own comps: comps a colleague shared with "
      + "their firm are not listed. Notes are never included.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        market: { type: "string", maxLength: 80, description: "'City, ST', e.g. 'Boise, ID'." },
        property_type: { type: "string", enum: PROPERTY_TYPES.slice() },
        transaction: { type: "string", enum: ["sale", "lease", "any"], default: "any" },
        months: { type: "integer", minimum: 1, maximum: 240 },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      },
    },
    outputSchema: outputSchema({
      comps: { type: "array", items: { type: "object" } },
      total: { type: "number" },
      market: NULLABLE_STRING,
    }),
    annotations: { title: "List my comps", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "collateral_check",
    title: "Collateral pre-screen",
    description: "Read a loan against a CompNinja report's own value range: loan-to-value at Low, Likely and High against the "
      + "lender's LTV limit (80% unless given), the value the loan needs, and whether a purchase price binds. The range always "
      + "comes from the referenced report (a ref from run_comp_report, get_report or list_reports); this tool takes no value of "
      + "its own. It is " + PRESCREEN + ", for deciding whether to order an appraisal. Nothing you pass here is stored.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["report_ref", "loan_amount"],
      properties: {
        report_ref: { type: "string", minLength: 5, maxLength: 120 },
        loan_amount: { type: "number", exclusiveMinimum: 0, maximum: 10000000000 },
        purchase_price: { type: "number", exclusiveMinimum: 0, maximum: 10000000000 },
        ltv_limit_pct: { type: "number", exclusiveMinimum: 0, maximum: 100 },
      },
    },
    outputSchema: outputSchema({
      verdict: { ...NULLABLE_STRING, description: "covered, depends, stretch or short." },
      limit_pct: { type: "number" },
      scenarios: { type: "array", items: { type: "object" } },
      required_value: NULLABLE_NUMBER,
      cushion_pct: NULLABLE_NUMBER,
      price_ltv_pct: NULLABLE_NUMBER,
      price_binds: { type: "boolean" },
      sentences: { type: "array", items: { type: "string" } },
      comps_only: NULLABLE_OBJECT,
      note: { type: "string" },
    }),
    annotations: { title: "Collateral pre-screen", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "bulk_value",
    title: "Value a list of addresses",
    description: "Value up to 50 addresses of one property type in the background, as the member's bulk valuation does at "
      + "compninja.co/bulk. Each address not searched recently is a billed search, and a run takes minutes. Returns a bulk: ref; "
      + "follow it with get_report. One run at a time per member, and a daily address limit applies.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["addresses", "property_type"],
      properties: {
        addresses: {
          type: "array", minItems: 1, maxItems: 50,
          items: { type: "string", minLength: 8, maxLength: 200 },
          description: "One street address with city and state per item.",
        },
        property_type: { type: "string", enum: PROPERTY_TYPES.slice() },
        transaction_focus: { type: "string", enum: ["both", "sales", "leases"], default: "both" },
        lookback_months: { type: "integer", minimum: 1, maximum: 120 },
        market_note: { type: "string", maxLength: 200 },
        label: { type: "string", maxLength: 120, description: "A name for the run." },
      },
    },
    outputSchema: outputSchema({
      total: { type: "number" },
      refused: { type: "array", items: { type: "object" } },
      left_today: NULLABLE_NUMBER,
      estimated_minutes: NULLABLE_NUMBER,
    }),
    annotations: { title: "Value a list of addresses", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
];
const TOOLS = Object.freeze(TOOL_DEFS.map((t) => Object.freeze(t)));

// The tools one grant sees. list_my_comps only with the private_comps scope
// AND the vault entitlement; collateral_check only while MCP_COLLATERAL is on.
function toolsFor({ privateComps = false, collateral = true } = {}) {
  return TOOLS.filter((t) => (t.name !== "list_my_comps" || privateComps === true)
    && (t.name !== "collateral_check" || collateral === true));
}

function toolNamed(name, visibility) {
  return toolsFor(visibility).find((t) => t.name === name) || null;
}

// --- argument checking ------------------------------------------------------
//
// The tool's own inputSchema is the one statement of what it accepts, so this
// reads it rather than restating it: the JSON Schema keywords the schemas
// above use, and nothing else.
function typeMatches(type, x) {
  switch (type) {
    case "string": return typeof x === "string";
    case "integer": return typeof x === "number" && Number.isInteger(x);
    case "number": return typeof x === "number" && Number.isFinite(x);
    case "boolean": return typeof x === "boolean";
    case "object": return Boolean(x) && typeof x === "object" && !Array.isArray(x);
    case "array": return Array.isArray(x);
    case "null": return x === null;
    default: return false;
  }
}

function validateValue(schema, x, path, errs) {
  if (!schema || errs.length) return;
  if (schema.type) {
    const types = [].concat(schema.type);
    if (!types.some((t) => typeMatches(t, x))) { errs.push(`${path} must be ${types.join(" or ")}.`); return; }
  }
  if (schema.enum && !schema.enum.includes(x)) { errs.push(`${path} must be one of: ${schema.enum.join(", ")}.`); return; }
  if (typeof x === "string") {
    if (schema.minLength != null && x.trim().length < schema.minLength) errs.push(`${path} is too short.`);
    else if (schema.maxLength != null && x.length > schema.maxLength) errs.push(`${path} is longer than ${schema.maxLength} characters.`);
  } else if (typeof x === "number") {
    if (schema.minimum != null && x < schema.minimum) errs.push(`${path} must be at least ${schema.minimum}.`);
    else if (schema.maximum != null && x > schema.maximum) errs.push(`${path} must be at most ${schema.maximum}.`);
    else if (schema.exclusiveMinimum != null && !(x > schema.exclusiveMinimum)) errs.push(`${path} must be more than ${schema.exclusiveMinimum}.`);
  } else if (Array.isArray(x)) {
    if (schema.minItems != null && x.length < schema.minItems) errs.push(`${path} needs at least ${schema.minItems} item(s).`);
    else if (schema.maxItems != null && x.length > schema.maxItems) errs.push(`${path} takes at most ${schema.maxItems} items.`);
    else if (schema.items) x.forEach((v, i) => validateValue(schema.items, v, `${path}[${i}]`, errs));
  } else if (x && typeof x === "object") {
    for (const k of schema.required || []) {
      if (!(k in x) || x[k] === undefined) { errs.push(`${path}.${k} is required.`); return; }
    }
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(x)) {
      if (props[k]) validateValue(props[k], v, `${path}.${k}`, errs);
      else if (schema.additionalProperties === false) errs.push(`${path}.${k} is not an argument this tool takes.`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validateValue(schema.additionalProperties, v, `${path}.${k}`, errs);
      }
      if (errs.length) return;
    }
  }
}

function checkArgs(tool, args) {
  const value = args === undefined || args === null ? {} : args;
  const errs = [];
  validateValue(tool.inputSchema, value, "arguments", errs);
  return errs.length ? { ok: false, message: errs[0] } : { ok: true, value };
}

// --- refs and links -----------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARE_ID_RE = /^[A-Za-z0-9_-]{6,32}$/; // /api/shared's own rule
const REF_KINDS = Object.freeze(["recent", "property", "share", "bulk"]);

// "recent:<uuid>" and friends, or null. A share id is the short url-safe one
// /r/<id> carries; the other three are uuids, checked here so a malformed one
// never reaches a Postgres uuid cast.
function parseRef(ref) {
  const m = /^([a-z]+):(.+)$/.exec(String(ref == null ? "" : ref).trim());
  if (!m || !REF_KINDS.includes(m[1])) return null;
  const id = m[2];
  if (m[1] === "share" ? !SHARE_ID_RE.test(id) : !UUID_RE.test(id)) return null;
  return { kind: m[1], id };
}

function refOf(kind, id) {
  return id ? `${kind}:${id}` : null;
}

function openUrlFor(siteUrl, kind, id) {
  const base = String(siteUrl || "").replace(/\/+$/, "");
  if (!id) return null;
  if (kind === "recent") return `${base}/?recent=${encodeURIComponent(id)}`;
  if (kind === "property") return `${base}/?property=${encodeURIComponent(id)}`;
  if (kind === "share") return `${base}/r/${encodeURIComponent(id)}`;
  if (kind === "bulk") return `${base}/bulk`;
  return null;
}

// --- the envelope -------------------------------------------------------------

function isoDate(v) {
  const t = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString();
}

// Every tool result, error results included (rule 1). `summary` is two to
// four plain lines for the member; the disclaimer is appended to it, and the
// whole structured result follows as JSON text for a client that reads only
// text content.
function finishToolResult(data, opts) {
  const o = opts || {};
  const out = { ...(data || {}) };
  out.disclaimer = DISCLAIMER;
  out.report_id = typeof out.report_id === "string" && out.report_id ? out.report_id : null;
  out.as_of = isoDate(out.as_of);
  if (!("ref" in out)) out.ref = null;
  if (!("open_url" in out)) out.open_url = null;
  const summary = String(o.summary || out.error || "").trim();
  const result = {
    content: [
      { type: "text", text: (summary ? summary + "\n\n" : "") + DISCLAIMER },
      { type: "text", text: JSON.stringify(out) },
    ],
    structuredContent: out,
  };
  if (o.isError) result.isError = true;
  return result;
}

// A business refusal (not Pro, a limit, not found): a result, never a
// JSON-RPC error, so Claude can tell the member what happened.
function toolError(sentence, extra) {
  return finishToolResult({ ...(extra || {}), error: String(sentence) }, { isError: true });
}

// --- money and numbers ---------------------------------------------------------

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const round = (v, places) => {
  const n = num(v);
  if (n === null) return null;
  const f = Math.pow(10, places || 0);
  return Math.round(n * f) / f;
};
const hero = (v) => {
  const n = num(v);
  return n === null || n <= 0 ? null : VALUATION.heroRound(n);
};

// Dollars as a sentence writes them, in the report's currency.
function moneyIn(currency) {
  const code = String(currency || "USD").toUpperCase();
  return (v) => {
    const n = num(v);
    if (n === null) return "";
    const whole = Math.round(n).toLocaleString("en-US");
    return code === "USD" ? "$" + whole : code + " " + whole;
  };
}

const text = (v, max) => (v == null ? "" : String(v)).slice(0, max || 300);

// --- a comp ------------------------------------------------------------------------

const isLease = (c) => String((c && c.transaction) || "").toLowerCase().startsWith("lease");

function safeUrl(u) {
  const s = String(u || "").trim();
  if (!/^https?:\/\//i.test(s)) return null;
  try { return new URL(s).href.slice(0, 2000); } catch (_) { return null; }
}

// The badge a comp has earned, in words (rule 3). Verified only from the
// server's stamp; a source_type of "verified" without it, "user" (an added
// comp lives in curation, never in a report's comps) or anything unknown is
// an Estimate; "Your comp" only on a comp the server flagged private.
function sourceOf(c) {
  const stamped = c.verified === true || String(c.verified).toLowerCase() === "true";
  if (stamped) return { tier: "verified", label: SOURCE_LABELS.verified };
  if (BLEND.isPrivateComp(c)) {
    return c.firm
      ? { tier: "broker_vault", label: `${text(c.firm, 80)} (shared)` }
      : { tier: "broker_vault", label: SOURCE_LABELS.broker_vault };
  }
  const tier = VALUATION.tierOf({ ...c, verified: false });
  if (!tier || tier === "verified" || tier === "user" || tier === "broker_vault") {
    return { tier: "estimate", label: SOURCE_LABELS.estimate };
  }
  return { tier, label: SOURCE_LABELS[tier] || SOURCE_LABELS.estimate };
}

function shapeComp(c) {
  if (!c || typeof c !== "object") return null;
  const src = sourceOf(c);
  const lease = isLease(c);
  const price = lease ? null : VALUATION.moneyOf(c.price_or_rate);
  // A sale's $/SF is the one the valuation read (price over size when the
  // comp states none); a lease's column is its rent.
  const perSf = num(lease ? VALUATION.numericValue(c.price_per_sqft) : VALUATION.salePsfOf(c));
  const size = num(VALUATION.numericValue(c.size_sqft));
  const dist = num(c.distance_mi);
  const cap = VALUATION.capRateOf(c);
  const out = {
    address: text(c.address, 200),
    date: text(c.date, 40),
    transaction: text(c.transaction, 40),
    price: price > 0 ? price : null,
    price_text: text(c.price_or_rate, 120),
    size_sqft: size > 0 ? size : null,
    // A lease's figure in this column is its annual rent, so it is named so.
    price_per_sqft: !lease && perSf > 0 ? round(perSf, 2) : null,
    rent_psf_yr: lease && perSf > 0 ? round(perSf, 2) : null,
    cap_rate: cap != null ? round(cap, 2) : null,
    distance_mi: dist != null && dist >= 0 ? round(dist, 1) : null,
    source: src.label,
    source_type: src.tier,
    source_url: safeUrl(c.source_url),
    private: BLEND.isPrivateComp(c),
  };
  if (BLEND.isPrivateComp(c) && c.firm) out.firm = text(c.firm, 80);
  return out;
}

const MAX_COMPS_OUT = 25;

// --- egress (rule 4) ---------------------------------------------------------

// The report that may leave for Anthropic. Without the scope every private
// comp becomes an anonymized basis row (the invited share's treatment); with
// it the member's OWN comps stay, and a colleague's (`firm`) never do.
// Returns the same object when nothing is hidden.
function egressReport(report, { keepOwn = false } = {}) {
  if (!report || typeof report !== "object" || !Array.isArray(report.comps)) return report;
  const hide = (c) => BLEND.isPrivateComp(c) && (!keepOwn || Boolean(c.firm));
  const hidden = report.comps.filter(hide);
  if (!hidden.length) return report;
  const anon = BLEND.anonymizePrivateComps({ comps: hidden, locked_basis: report.locked_basis });
  return { ...report, comps: report.comps.filter((c) => !hide(c)), locked_basis: anon.locked_basis };
}

// --- a report ------------------------------------------------------------------------

function shapeConfidence(g) {
  if (!g || !CONFIDENCE_TAGS[g.level]) return null;
  return { level: g.level, label: CONFIDENCE_TAGS[g.level], reason: g.reason || null, sentence: confidenceSentence(g) };
}

/**
 * A report as a tool answers it.
 *
 *   report  the viewer's served report, BEFORE egress: the cap-rate band and
 *           the private count read every comp the value read
 *   shown   egressReport(report): the comps that may be listed
 *   valued  BULK.valueFromReport(report, ...) or null
 *   ctx     { address, propertyType, txFocus, months, netLease, servedFromCache }
 *
 * Returns { data, summary } for finishToolResult; the caller adds report_id,
 * as_of, ref and open_url.
 */
function shapeReport({ report, shown, valued, ctx }) {
  const rep = report && typeof report === "object" ? report : {};
  const vis = shown && typeof shown === "object" ? shown : rep;
  const c = ctx || {};
  const fmt = moneyIn(rep.currency);
  const comps = Array.isArray(rep.comps) ? rep.comps : [];
  const listed = Array.isArray(vis.comps) ? vis.comps : [];
  const leaseCount = comps.filter(isLease).length;

  let value = null;
  let reason = null;
  let capBand = null;
  let compsOnly = null;
  let ownSale = null;
  let confidence = null;
  let note = null;

  if (c.txFocus === "leases") {
    reason = "leases_only";
  } else if (c.netLease) {
    // Flow 3i: $/SF valued a leased pad at about 30% of its price, so a net
    // lease gets the comps' cap rates and no dollar figure without its NOI,
    // which never leaves the member's browser (rule 6).
    reason = "net_lease_needs_noi";
    const b = VALUATION.capRateBand(comps);
    capBand = b ? { low: round(b.low, 2), likely: round(b.mid, 2), high: round(b.high, 2), comps: b.n } : null;
  } else if (!valued) {
    reason = "no_sale_comps";
  } else {
    const own = valued.own_sale || null;
    const anchored = Boolean(own && own.anchored);
    value = {
      low: hero(valued.value_low),
      likely: hero(valued.value_likely),
      high: hero(valued.value_high),
      currency: String(rep.currency || "USD").toUpperCase(),
      basis: anchored ? (num(valued.comps_likely) != null ? "comps_and_own_sale" : "own_sale") : "comps",
      psf_low: round(valued.psf_low, 2),
      psf_likely: round(valued.psf_mid, 2),
      psf_high: round(valued.psf_high, 2),
      size_sqft: num(valued.size_sqft),
      size_source: valued.size_source || null,
      sale_comps: num(valued.sale_comps) || 0,
      full_spread: valued.trimmed !== true,
    };
    if (value.likely == null) reason = "no_size";
    if (num(valued.comps_likely) != null && anchored) {
      compsOnly = { low: hero(valued.comps_low), likely: hero(valued.comps_likely), high: hero(valued.comps_high) };
    }
    if (own) {
      ownSale = {
        weighed_in: anchored,
        weight: anchored ? round(own.weight, 2) : 0,
        price: num(own.price),
        date: text(own.date, 40) || null,
        at_report_date: num(own.indexed),
        half_weight: own.half || null,
        refused: own.refused ? String(own.why || own.refused) : null,
      };
    }
    if (anchored) {
      note = "This value starts from the building's own reported sale"
        + (ownSale && ownSale.date ? ` (${ownSale.date})` : "")
        + ". That it lands near that price says nothing about how close CompNinja's estimates land in general.";
    }
    // Null whenever the sale is weighed in, at any weight (rule 2).
    confidence = anchored ? null : shapeConfidence(valued.confidence);
  }

  const shapedComps = listed.slice(0, MAX_COMPS_OUT).map(shapeComp).filter(Boolean);
  const privateTotal = comps.filter(BLEND.isPrivateComp).length;
  const privateShown = listed.filter(BLEND.isPrivateComp).length;
  const data = {
    status: "done",
    address: text(c.address, 200),
    property_type: text(c.propertyType, 40),
    transaction_focus: c.txFocus || "both",
    lookback_months: num(c.months),
    value,
    value_reason: reason,
    cap_rate_band: capBand,
    comps_only: compsOnly,
    own_sale: ownSale,
    confidence,
    market_summary: text(rep.summary, 2000) || null,
    market_trend: text(rep.market_trend, 600) || null,
    value_drivers: (Array.isArray(rep.value_drivers) ? rep.value_drivers : []).slice(0, 8).map((d) => text(d, 300)),
    comps: shapedComps,
    comps_total: listed.length,
    private: { count: privateTotal, included: privateShown },
    served_from_cache: c.servedFromCache === true,
    note,
  };

  // The lines a member reads.
  const lines = [];
  const where = `${data.address} (${data.property_type})`;
  if (reason === "leases_only") {
    lines.push(`${where}: a leases-only search, so there is no sale value; ${leaseCount} lease comp${leaseCount === 1 ? "" : "s"} came back.`);
  } else if (reason === "net_lease_needs_noi") {
    lines.push(capBand
      ? `${where}: a net-leased property is valued on cap rates. The comps trade at ${capBand.low}% to ${capBand.high}% (likely ${capBand.likely}%); the property's NOI divided by a rate gives its value.`
      : `${where}: a net-leased property is valued on cap rates, and too few comps stated one.`);
  } else if (reason === "no_sale_comps") {
    lines.push(`${where}: no priced sale comps came back in this window. A longer lookback_months may find some.`);
  } else if (reason === "no_size") {
    lines.push(`${where}: the sale comps trade at $${value.psf_low} to $${value.psf_high} per SF (likely $${value.psf_likely}), `
      + "but the building's size was not found, so there is no dollar value. Run it again with building_sf.");
  } else if (value) {
    const how = value.basis === "comps"
      ? `from ${value.sale_comps} sale comp${value.sale_comps === 1 ? "" : "s"}`
      : value.basis === "own_sale" ? "from the building's own recent sale"
      : `from the building's own recent sale and ${value.sale_comps} sale comp${value.sale_comps === 1 ? "" : "s"}`;
    lines.push(`${where}: likely ${fmt(value.likely)}`
      + (value.low != null && value.high != null ? `, range ${fmt(value.low)} to ${fmt(value.high)}` : "")
      + `, ${how}.`);
  }
  if (confidence) lines.push(`${confidence.label}. ${confidence.sentence}`);
  if (privateTotal > privateShown) {
    lines.push(`${privateTotal - privateShown} of the comps counted are private and are not listed.`);
  }
  return { data, summary: lines.join("\n") };
}

// The answer to a search still running past the wait (plan §6.1 "Timing").
function runningResult({ address, propertyType, retryAfterSeconds }) {
  const message = "The search is still running. Call run_comp_report again with the same inputs; "
    + "it joins the search in progress at no extra cost.";
  return {
    data: {
      status: "running",
      address: text(address, 200),
      property_type: text(propertyType, 40),
      retry_after_seconds: Math.max(5, Math.round(num(retryAfterSeconds) || 30)),
      message,
    },
    summary: message,
  };
}

// --- collateral ------------------------------------------------------------------

function shapeScenario(s) {
  if (!s) return null;
  return {
    key: s.key,
    value: hero(s.value),
    measured_on: s.basisIs === "price" ? "purchase_price" : "value",
    basis: Math.round(s.basis),
    max_loan: Math.round(s.maxLoan),
    ltv_pct: s.ltvPct == null ? null : round(s.ltvPct, 1),
    within_limit: s.within,
  };
}

function shapeSummary(s, d) {
  return {
    verdict: s.verdict,
    scenarios: s.scenarios.map(shapeScenario),
    required_value: s.requiredValue == null ? null : Math.round(s.requiredValue),
    cushion_pct: round(s.cushionPct, 1),
    price_ltv_pct: round(s.priceLtvPct, 1),
    price_binds: s.priceBinds === true,
    sentences: d && Array.isArray(d.read) ? d.read.slice() : [],
  };
}

/**
 * collateral_check's answer. `s` and `d` are COLLATERAL.summarize and
 * describe over the report's own range; `compsOnly` the same pair over the
 * comps alone, when the building's own sale was weighed in (the card's
 * second line). The caller's figures are in here because the caller sent
 * them; nothing in this function stores or logs anything.
 */
function shapeCollateral({ s, d, compsOnly, address }) {
  const main = shapeSummary(s, d);
  const data = {
    ...main,
    limit_pct: s.limitPct,
    comps_only: compsOnly && compsOnly.s ? shapeSummary(compsOnly.s, compsOnly.d) : null,
    note: "This is " + PRESCREEN + ". It reads the loan against the report's own Low, Likely and High, "
      + "to help decide whether to order an appraisal; it never stands in for one.",
  };
  const lines = [];
  if (address) lines.push(`Collateral pre-screen for ${text(address, 200)}.`);
  lines.push(...main.sentences);
  if (data.comps_only && data.comps_only.sentences.length) {
    lines.push("Against the comps alone: " + data.comps_only.sentences[0]);
  }
  lines.push("This is " + PRESCREEN + ".");
  return { data, summary: lines.join("\n") };
}

// --- a bulk run -------------------------------------------------------------------

/**
 * A bulk run as get_report answers it. `job` is bulkJobRow's shape, `items`
 * bulkItemRow's, `progress` bulkProgressFor's (or null).
 */
function shapeBulk({ job, items, progress }) {
  const rows = (Array.isArray(items) ? items : []).map((it) => ({
    position: num(it.position),
    address: text(it.address, 200),
    status: text(it.status, 20),
    error: it.error ? text(it.error, 300) : null,
    value_low: hero(it.value_low),
    value_likely: hero(it.value_likely),
    value_high: hero(it.value_high),
    size_sqft: num(it.size_sqft),
    sale_comps: num(it.sale_comps),
    ref: refOf("recent", it.recent_item_id),
  }));
  const valued = rows.filter((r) => r.value_likely != null).length;
  const j = job || {};
  const bulk = {
    status: text(j.status, 20),
    label: j.label ? text(j.label, 120) : null,
    property_type: text(j.property_type, 40),
    total: num(j.total) || rows.length,
    done: num(j.done_count) || 0,
    valued,
    started_at: j.created_at || null,
    finished_at: j.finished_at || null,
    seconds_left: progress && num(progress.left_ms) != null ? Math.round(progress.left_ms / 1000) : null,
    rows,
  };
  const summary = `Bulk run${bulk.label ? ` "${bulk.label}"` : ""} (${bulk.property_type}): ${bulk.status}, `
    + `${bulk.done} of ${bulk.total} done, ${valued} valued.`
    + (bulk.seconds_left != null && bulk.status === "running" ? ` About ${Math.max(1, Math.round(bulk.seconds_left / 60))} min left.` : "");
  return { data: { kind: "bulk", bulk }, summary };
}

// --- the member's own comps (list_my_comps) ----------------------------------------
//
// An allowlist over vault-api.js's contract, never a copy-and-delete: a field
// added to that contract later does not leave for Anthropic by default.
// Dropped on purpose: plumbing (ids of uploads, keys), the building's
// coordinates and facts, review state, and NOTES, which a broker writes for
// themselves (the comp sheet leaves them out for the same reason).
const MCP_COMP_FIELDS = Object.freeze([
  "id", "market", "property_type", "address", "deal_date", "transaction",
  "price", "size_sqft", "price_per_sqft", "cap_rate",
  "rent_psf", "rent_basis", "lease_type", "rent_psf_yr", "lease_expiry", "option_notice_date",
  "clear_height", "dock_doors", "building_class", "floor_plate", "center_type", "anchor_tenant",
  "units", "price_per_unit", "lot_acres", "price_per_acre", "zoning", "beds_baths",
  "tenancy", "year_built", "published", "created_at", "inherited",
]);

function pickCompFields(apiComp) {
  const out = {};
  if (!apiComp || typeof apiComp !== "object") return out;
  for (const f of MCP_COMP_FIELDS) {
    if (f in apiComp && apiComp[f] !== null && apiComp[f] !== undefined && apiComp[f] !== "") out[f] = apiComp[f];
  }
  return out;
}

// --- the stream (plan §2, "The run stream") ----------------------------------------

// openSse's first write, for its reason: a proxy that buffers the first 2 KB
// would otherwise hold the stream's opening frames.
const SSE_PREAMBLE = ":" + " ".repeat(2048) + "\n\n";
// The heartbeat is a COMMENT. openSse's `event: ping` is not a JSON-RPC
// message, and a client parsing every frame as one would choke on it.
const SSE_KEEPALIVE = ": keepalive\n\n";

// Every frame is `event: message`: a client reads only those as JSON-RPC.
function sseFrame(obj) {
  return "event: message\ndata: " + JSON.stringify(obj) + "\n\n";
}

// Streamed only when the client both accepts SSE and sent a progress token.
function wantsStream(accept, params) {
  const meta = params && params._meta;
  return /text\/event-stream/i.test(String(accept || "")) && Boolean(meta) && isRpcId(meta.progressToken);
}

function progressNotification(token, progress, total, message) {
  return {
    jsonrpc: "2.0",
    method: "notifications/progress",
    params: { progressToken: token, progress, total, message },
  };
}

// `progress` is elapsed seconds and only rises; `total` is the usual length
// of a search, pushed out ahead of the elapsed time once a search runs long.
function progressFigures(previous, elapsedSeconds, typicalSeconds) {
  const progress = Math.max(num(previous) || 0, Math.floor(num(elapsedSeconds) || 0));
  const total = Math.max(Math.round(num(typicalSeconds) || 45), progress + 5);
  return { progress, total };
}

// Folds one of runCompSearch's progress events into a phase and counts.
// Reads the event's phase and numbers only: a comp's address and price, and
// a search's query, never reach the state, so they cannot reach a message.
function trackProgress(state, evt) {
  const s = state || { phase: "starting", searches: 0, comps: 0 };
  const e = evt && typeof evt === "object" ? evt : {};
  const n = num(e.n) || 0;
  if (e.phase === "start" || e.phase === "search" || e.phase === "results") {
    s.phase = "searching";
    s.searches = Math.max(s.searches, n);
  } else if (e.phase === "comp") {
    s.phase = "writing";
    s.comps = Math.max(s.comps, n);
  } else if (e.phase === "writing" || e.phase === "drafting" || e.phase === "field") {
    s.phase = "writing";
  } else if (e.phase === "retry") {
    s.phase = "retrying";
  }
  return s;
}

function progressMessage(state) {
  const s = state || {};
  const comps = s.comps > 0 ? ` (${s.comps} comp${s.comps === 1 ? "" : "s"} found so far)` : "";
  if (s.phase === "searching") return `Searching the web${s.searches > 0 ? ` (${s.searches} search${s.searches === 1 ? "" : "es"} so far)` : ""}`;
  if (s.phase === "writing") return "Writing the report" + comps;
  if (s.phase === "retrying") return "Retrying the search";
  if (s.phase === "joined") return "Waiting on the search already running for these inputs";
  return "Starting the search";
}

module.exports = {
  PROTOCOL_VERSIONS, LATEST_PROTOCOL_VERSION, HEADERLESS_PROTOCOL_VERSION, SERVER_INFO, ERR, METHODS,
  rpcResult, rpcError, parseMessage, protocolVersionFromHeader, negotiateProtocolVersion, initializeResult,
  DISCLAIMER, PRESCREEN, INSTRUCTIONS,
  SOURCE_LABELS, DEFAULT_LOOKBACK, CONFIDENCE_TAGS, confidenceSentence,
  PROPERTY_TYPES, ENVELOPE_REQUIRED, TOOLS, toolsFor, toolNamed, checkArgs,
  parseRef, refOf, openUrlFor,
  finishToolResult, toolError,
  moneyIn, shapeComp, sourceOf, MAX_COMPS_OUT, egressReport, shapeConfidence, shapeReport, runningResult,
  shapeCollateral, shapeBulk, MCP_COMP_FIELDS, pickCompFields,
  SSE_PREAMBLE, SSE_KEEPALIVE, sseFrame, wantsStream, progressNotification, progressFigures, trackProgress, progressMessage,
};
