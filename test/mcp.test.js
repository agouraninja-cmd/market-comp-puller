// mcp.js: the Claude connector's protocol and tool shapes (2026-12-03). Pure
// rules only; test/mcp-run.test.js and test/mcp-tools-run.test.js prove the
// wiring against a real server.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MCP = require("../mcp.js");
const BULK = require("../bulk.js");
const COLLATERAL = require("../collateral-check.js");
const VAULTAPI = require("../vault-api.js");

const INDEX = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

const sale = (n, price, size, date, extra) => ({
  address: `${n} Warehouse Way, Boise, ID 83702`,
  date, transaction: "Sale",
  size_sqft: String(size), price_or_rate: `$${price.toLocaleString("en-US")}`,
  source_type: "public_record",
  source_url: "https://www.loopnet.com/Listing/example",
  ...(extra || {}),
});

function sampleReport() {
  return {
    summary: "Industrial sales near the subject have been steady.",
    value_drivers: ["Vacancy is tight.", "Rents are rising."],
    market_trend: "Prices up modestly year over year.",
    annual_price_trend_pct: 3,
    subject_size_sqft: "20000",
    subject_size_source: "county records",
    currency: "USD",
    comps: [
      sale(100, 1900000, 20000, "2026-05-10"),
      sale(200, 2050000, 20500, "2026-03-02"),
      sale(300, 1750000, 19000, "2025-12-14"),
      sale(400, 2200000, 21000, "2026-06-20"),
      sale(500, 1980000, 20200, "2026-01-08"),
    ],
  };
}

// --- JSON-RPC -----------------------------------------------------------------

test("parseMessage: parse errors, batches, bad ids and params are refused with the right code", () => {
  const bad = MCP.parseMessage("{not json");
  assert.equal(bad.kind, "error");
  assert.equal(bad.status, 400);
  assert.equal(bad.response.error.code, -32700);
  assert.equal(bad.response.id, null);

  const batch = MCP.parseMessage(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]));
  assert.equal(batch.kind, "error");
  assert.equal(batch.response.error.code, -32600);
  assert.match(batch.response.error.message, /Batched/);

  assert.equal(MCP.parseMessage(JSON.stringify({ id: 1, method: "ping" })).response.error.code, -32600, "no jsonrpc");
  assert.equal(MCP.parseMessage(JSON.stringify({ jsonrpc: "2.0", id: null, method: "ping" })).response.error.code, -32600, "a null id");
  assert.equal(MCP.parseMessage(JSON.stringify({ jsonrpc: "2.0", id: 1.5, method: "ping" })).response.error.code, -32600, "a fractional id");
  const arr = MCP.parseMessage(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: [] }));
  assert.equal(arr.response.error.code, -32600);
  assert.equal(arr.response.id, 3, "the id is echoed when it can be");
});

test("parseMessage: a request, a notification and a response are told apart", () => {
  const req = MCP.parseMessage(JSON.stringify({ jsonrpc: "2.0", id: "a1", method: "tools/list" }));
  assert.deepEqual(req, { kind: "request", id: "a1", method: "tools/list", params: {} });
  const note = MCP.parseMessage(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  assert.equal(note.kind, "notification");
  assert.equal(note.method, "notifications/initialized");
  const reply = MCP.parseMessage(JSON.stringify({ jsonrpc: "2.0", id: 9, result: {} }));
  assert.equal(reply.kind, "response");
});

test("protocol version: absent is 2025-03-26, unknown is refused, initialize echoes or answers the newest", () => {
  assert.deepEqual(MCP.protocolVersionFromHeader(undefined), { ok: true, version: "2025-03-26" });
  assert.deepEqual(MCP.protocolVersionFromHeader(""), { ok: true, version: "2025-03-26" });
  assert.deepEqual(MCP.protocolVersionFromHeader("2025-06-18"), { ok: true, version: "2025-06-18" });
  assert.equal(MCP.protocolVersionFromHeader("2024-01-01").ok, false);
  assert.equal(MCP.negotiateProtocolVersion("2025-03-26"), "2025-03-26");
  assert.equal(MCP.negotiateProtocolVersion("2099-01-01"), MCP.LATEST_PROTOCOL_VERSION);
  assert.equal(MCP.LATEST_PROTOCOL_VERSION, "2025-11-25");

  const init = MCP.initializeResult({ protocolVersion: "2025-06-18" });
  assert.equal(init.protocolVersion, "2025-06-18");
  assert.deepEqual(init.capabilities, { tools: { listChanged: false } });
  assert.equal(init.serverInfo.name, "compninja");
  assert.equal(init.serverInfo.title, "CompNinja");
  assert.equal(typeof init.serverInfo.version, "string");
  assert.equal(init.instructions, MCP.INSTRUCTIONS);
});

// --- the tools ------------------------------------------------------------------

test("every tool has a schema in, a schema out that requires the envelope, and all four hints", () => {
  const names = MCP.TOOLS.map((t) => t.name);
  assert.deepEqual(names, ["run_comp_report", "get_report", "list_reports", "list_my_comps", "collateral_check", "bulk_value"]);
  for (const t of MCP.TOOLS) {
    assert.equal(t.inputSchema.type, "object", t.name);
    assert.equal(t.outputSchema.type, "object", t.name);
    for (const k of ["disclaimer", "report_id", "as_of"]) {
      assert.ok(t.outputSchema.required.includes(k), `${t.name} requires ${k}`);
      assert.ok(t.outputSchema.properties[k], `${t.name} describes ${k}`);
    }
    for (const h of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      assert.equal(typeof t.annotations[h], "boolean", `${t.name}.${h}`);
    }
    assert.equal(t.annotations.destructiveHint, false, t.name);
    assert.ok(t.description.length > 40, t.name);
  }
  const by = Object.fromEntries(MCP.TOOLS.map((t) => [t.name, t.annotations]));
  for (const n of ["run_comp_report", "bulk_value"]) {
    assert.equal(by[n].readOnlyHint, false, n);
    assert.equal(by[n].openWorldHint, true, n);
  }
  for (const n of ["get_report", "list_reports", "list_my_comps", "collateral_check"]) {
    assert.equal(by[n].readOnlyHint, true, n);
    assert.equal(by[n].idempotentHint, true, n);
  }
});

test("toolsFor: list_my_comps only with the private comps scope, collateral_check only while it is on", () => {
  const names = (v) => MCP.toolsFor(v).map((t) => t.name);
  assert.ok(!names().includes("list_my_comps"));
  assert.ok(names().includes("collateral_check"));
  assert.ok(names({ privateComps: true }).includes("list_my_comps"));
  assert.ok(!names({ collateral: false }).includes("collateral_check"));
  assert.equal(MCP.toolNamed("list_my_comps", {}), null, "a hidden tool cannot be called by name");
  assert.ok(MCP.toolNamed("run_comp_report", {}));
});

test("checkArgs reads the tool's own schema: required, enums, integers, ranges and unknown arguments", () => {
  const run = MCP.toolNamed("run_comp_report", {});
  assert.equal(MCP.checkArgs(run, { address: "100 Main St, Boise, ID" }).ok, false, "property_type is required");
  assert.equal(MCP.checkArgs(run, { address: "100 Main St, Boise, ID", property_type: "Castle" }).ok, false);
  assert.equal(MCP.checkArgs(run, { address: "100 Main St, Boise, ID", property_type: "Industrial", lookback_months: 6.5 }).ok, false);
  assert.equal(MCP.checkArgs(run, { address: "100 Main St, Boise, ID", property_type: "Industrial", building_sf: 0 }).ok, false);
  const extra = MCP.checkArgs(run, { address: "100 Main St, Boise, ID", property_type: "Industrial", noi: 100000 });
  assert.equal(extra.ok, false, "an NOI is not an argument: it never leaves the member's browser");
  assert.match(extra.message, /noi/);
  const ok = MCP.checkArgs(run, { address: "100 Main St, Boise, ID", property_type: "Industrial", details: { clear_height: 32 } });
  assert.equal(ok.ok, true);

  const bulk = MCP.toolNamed("bulk_value", {});
  const many = Array.from({ length: 51 }, (_, i) => `${i + 1} Main St, Boise, ID`);
  assert.equal(MCP.checkArgs(bulk, { addresses: many, property_type: "Office" }).ok, false);
  assert.equal(MCP.checkArgs(bulk, { addresses: [], property_type: "Office" }).ok, false);
  assert.equal(MCP.checkArgs(bulk, { addresses: many.slice(0, 50), property_type: "Office" }).ok, true);

  const coll = MCP.toolNamed("collateral_check", {});
  assert.equal(MCP.checkArgs(coll, { report_ref: "recent:x", loan_amount: -1 }).ok, false);
  assert.equal(MCP.checkArgs(coll, { report_ref: "recent:x", loan_amount: 1, ltv_limit_pct: 120 }).ok, false);
  assert.equal(MCP.checkArgs(MCP.toolNamed("list_reports", {}), undefined).ok, true, "no arguments is an empty object");
});

test("refs: four kinds, uuids checked, share ids are /r/'s, and each opens where it lives", () => {
  const id = "0b6e2f5c-1c1d-4a8e-9f00-3a2b1c0d9e8f";
  assert.deepEqual(MCP.parseRef(`recent:${id}`), { kind: "recent", id });
  assert.deepEqual(MCP.parseRef(`property:${id}`), { kind: "property", id });
  assert.deepEqual(MCP.parseRef(`bulk:${id}`), { kind: "bulk", id });
  assert.deepEqual(MCP.parseRef("share:Ab_9-xyz"), { kind: "share", id: "Ab_9-xyz" });
  assert.equal(MCP.parseRef("recent:abc"), null, "a malformed uuid never reaches a uuid cast");
  assert.equal(MCP.parseRef("share:a/b"), null);
  assert.equal(MCP.parseRef(`vault:${id}`), null);
  assert.equal(MCP.parseRef(""), null);
  assert.equal(MCP.openUrlFor("https://compninja.co/", "recent", id), `https://compninja.co/?recent=${id}`);
  assert.equal(MCP.openUrlFor("https://compninja.co", "property", id), `https://compninja.co/?property=${id}`);
  assert.equal(MCP.openUrlFor("https://compninja.co", "share", "Ab_9-xyz"), "https://compninja.co/r/Ab_9-xyz");
  assert.equal(MCP.openUrlFor("https://compninja.co", "bulk", id), "https://compninja.co/bulk");
});

// --- the envelope -------------------------------------------------------------------

test("finishToolResult stamps the disclaimer and the envelope on every result, errors included", () => {
  const r = MCP.finishToolResult({ report_id: "abc", as_of: "2026-12-01T00:00:00.000Z", value: { likely: 1 } }, { summary: "Likely $1." });
  assert.equal(r.structuredContent.disclaimer, MCP.DISCLAIMER);
  assert.equal(r.structuredContent.report_id, "abc");
  assert.equal(r.structuredContent.as_of, "2026-12-01T00:00:00.000Z");
  assert.equal(r.structuredContent.ref, null);
  assert.equal(r.structuredContent.open_url, null);
  assert.equal(r.content.length, 2);
  assert.equal(r.content[0].type, "text");
  assert.ok(r.content[0].text.startsWith("Likely $1."));
  assert.ok(r.content[0].text.endsWith(MCP.DISCLAIMER));
  assert.deepEqual(JSON.parse(r.content[1].text), r.structuredContent);
  assert.equal("isError" in r, false);

  const blank = MCP.finishToolResult({});
  assert.equal(blank.structuredContent.report_id, null);
  assert.ok(!Number.isNaN(Date.parse(blank.structuredContent.as_of)));

  const e = MCP.toolError("That report was not found.");
  assert.equal(e.isError, true);
  assert.equal(e.structuredContent.error, "That report was not found.");
  assert.equal(e.structuredContent.disclaimer, MCP.DISCLAIMER);
  assert.ok(e.content[0].text.startsWith("That report was not found."));
  assert.match(MCP.DISCLAIMER, /not an appraisal and not a bank evaluation/);
});

// --- a comp -------------------------------------------------------------------------

test("a comp's source: Verified only from the server's stamp, the unknown is an Estimate, links only http(s)", () => {
  const base = sale(1, 1000000, 10000, "2026-01-01");
  assert.equal(MCP.shapeComp({ ...base, source_type: "verified" }).source, "Estimate", "claimed, not stamped");
  assert.equal(MCP.shapeComp({ ...base, source_type: "verified", verified: true }).source, "Verified");
  assert.equal(MCP.shapeComp({ ...base, verified: true }).source, "Verified");
  assert.equal(MCP.shapeComp({ ...base, source_type: "rumour" }).source, "Estimate");
  assert.equal(MCP.shapeComp({ ...base, source_type: "user" }).source, "Estimate");
  assert.equal(MCP.shapeComp({ ...base, source_type: "broker_vault" }).source, "Estimate", "no private flag, no ownership claim");
  assert.equal(MCP.shapeComp(base).source, "Public record");
  assert.equal(MCP.shapeComp({ ...base, source_type: "listing" }).source, "Listing");
  assert.equal(MCP.shapeComp({ ...base, source_type: "news" }).source, "News");
  assert.equal(MCP.shapeComp({ ...base, source_type: "broker_vault", private: true }).source, "Your comp");
  const firm = MCP.shapeComp({ ...base, source_type: "broker_vault", private: true, firm: "Acme Realty" });
  assert.equal(firm.source, "Acme Realty (shared)");
  assert.equal(firm.firm, "Acme Realty");

  assert.equal(MCP.shapeComp({ ...base, source_url: "javascript:alert(1)" }).source_url, null);
  assert.equal(MCP.shapeComp({ ...base, source_url: "data:text/html,x" }).source_url, null);
  assert.equal(MCP.shapeComp({ ...base, source_url: "https://example.com/a" }).source_url, "https://example.com/a");

  const s = MCP.shapeComp(base);
  assert.equal(s.price, 1000000);
  assert.equal(s.price_per_sqft, 100);
  assert.equal(s.rent_psf_yr, null);
  const lease = MCP.shapeComp({ ...base, transaction: "Lease", price_or_rate: "$12.00/SF/yr", price_per_sqft: "12" });
  assert.equal(lease.price, null, "a rent is not a price");
  assert.equal(lease.price_per_sqft, null);
  assert.equal(lease.rent_psf_yr, 12);
});

// --- ⚠ mirrors of index.html ----------------------------------------------------------

test("⚠ SOURCE_LABELS are index.html's SOURCE_TIERS labels", () => {
  const m = INDEX.match(/const SOURCE_TIERS = (\{[\s\S]*?\n  \});/);
  assert.ok(m, "index.html's SOURCE_TIERS literal not found");
  const tiers = new Function(`return (${m[1]});`)();
  const labels = Object.fromEntries(Object.entries(tiers).map(([k, v]) => [k, v.label]));
  assert.deepEqual({ ...MCP.SOURCE_LABELS }, labels);
});

test("⚠ DEFAULT_LOOKBACK is index.html's RECOMMENDED_LOOKBACK", () => {
  const m = INDEX.match(/const RECOMMENDED_LOOKBACK = (\{[^}]*\});/);
  assert.ok(m, "index.html's RECOMMENDED_LOOKBACK literal not found");
  assert.deepEqual({ ...MCP.DEFAULT_LOOKBACK }, new Function(`return (${m[1]});`)());
  for (const t of MCP.PROPERTY_TYPES) assert.ok(MCP.DEFAULT_LOOKBACK[t] > 0, t);
});

test("⚠ CONFIDENCE_TAGS and confidenceSentence say what the hero says, for every reason", () => {
  const start = INDEX.indexOf("const CONFIDENCE_TAGS");
  const end = INDEX.indexOf("function drawConfidence", start);
  assert.ok(start > 0 && end > start, "index.html's confidence words not found");
  const page = new Function(`${INDEX.slice(start, end)}; return { CONFIDENCE_TAGS, confidenceSentence };`)();
  assert.deepEqual({ ...MCP.CONFIDENCE_TAGS }, page.CONFIDENCE_TAGS);
  const grades = [];
  for (const reason of ["closings", "mixed", "few", "asking", "no_closings", "far", "other"]) {
    for (const distMed of [null, 1, 3.6, 14]) {
      for (const [closedShare, askShare] of [[0.8, 0.1], [0.3, 0.5]]) {
        grades.push({ reason, distMed, closedShare, askShare });
      }
    }
  }
  for (const g of grades) {
    if (g.reason === "far" && g.distMed === null) continue;
    assert.equal(MCP.confidenceSentence(g), page.confidenceSentence(g), JSON.stringify(g));
  }
});

// --- a report -----------------------------------------------------------------------

const CTX = { address: "1 Subject St, Boise, ID 83702", propertyType: "Industrial", txFocus: "both", months: 24 };

test("shapeReport words BULK.valueFromReport's figures and lists the comps with their sources", () => {
  const rep = sampleReport();
  const valued = BULK.valueFromReport(rep, { propertyType: "Industrial", address: CTX.address, asOf: Date.parse("2026-07-01") });
  const { data, summary } = MCP.shapeReport({ report: rep, shown: rep, valued, ctx: CTX });
  assert.equal(data.status, "done");
  assert.equal(data.value.basis, "comps");
  assert.equal(data.value.likely, require("../valuation.js").heroRound(valued.value_likely));
  assert.ok(data.value.low <= data.value.likely && data.value.likely <= data.value.high);
  assert.equal(data.value.size_sqft, 20000);
  assert.equal(data.comps.length, 5);
  assert.ok(data.comps.every((c) => c.source === "Public record" && c.source_url.startsWith("https://")));
  assert.equal(data.value_reason, null);
  assert.deepEqual(data.value_drivers, rep.value_drivers);
  assert.match(summary, /likely \$/);
  assert.equal(data.served_from_cache, false);
});

test("the confidence grade is null whenever the building's own sale is weighed in, at any weight", () => {
  const rep = sampleReport();
  const grade = { level: "high", reason: "closings", closedShare: 1, askShare: 0, distMed: 2, n: 5 };
  const valued = {
    value_low: 1900000, value_likely: 2000000, value_high: 2100000,
    psf_low: 95, psf_mid: 100, psf_high: 105, size_sqft: 20000, sale_comps: 5, trimmed: true,
    comps_low: 1800000, comps_likely: 1950000, comps_high: 2050000,
    own_sale: { anchored: true, weight: 0.3, price: 2100000, date: "2023-06", indexed: 2150000, half: null, refused: false, why: null },
    confidence: grade,
  };
  const led = MCP.shapeReport({ report: rep, shown: rep, valued, ctx: CTX }).data;
  assert.equal(led.confidence, null);
  assert.equal(led.value.basis, "comps_and_own_sale");
  assert.deepEqual(led.comps_only, { low: 1800000, likely: 1950000, high: 2050000 });
  assert.equal(led.own_sale.weighed_in, true);
  assert.match(led.note, /says nothing about how close/);

  const plain = MCP.shapeReport({ report: rep, shown: rep, valued: { ...valued, own_sale: null }, ctx: CTX }).data;
  assert.equal(plain.confidence.level, "high");
  assert.equal(plain.confidence.label, "Higher confidence");
  assert.equal(plain.comps_only, null);
  assert.equal(plain.note, null);
});

test("leases only and net lease answer without a dollar value, and say why", () => {
  const rep = sampleReport();
  const leases = MCP.shapeReport({ report: rep, shown: rep, valued: null, ctx: { ...CTX, txFocus: "leases" } }).data;
  assert.equal(leases.value, null);
  assert.equal(leases.value_reason, "leases_only");

  const nl = {
    ...rep,
    comps: rep.comps.map((c, i) => ({ ...c, cap_rate: `${6 + i * 0.25}%` })),
  };
  const valued = BULK.valueFromReport(nl, { propertyType: "Retail", address: CTX.address, netLease: true });
  const net = MCP.shapeReport({ report: nl, shown: nl, valued, ctx: { ...CTX, propertyType: "Retail", netLease: true } });
  assert.equal(net.data.value, null, "no $/SF value for a net-leased pad");
  assert.equal(net.data.value_reason, "net_lease_needs_noi");
  assert.ok(net.data.cap_rate_band && net.data.cap_rate_band.low >= 6 && net.data.cap_rate_band.high <= 7);
  assert.match(net.summary, /cap rates/);

  const none = MCP.shapeReport({ report: { comps: [] }, shown: { comps: [] }, valued: null, ctx: CTX }).data;
  assert.equal(none.value_reason, "no_sale_comps");
});

test("egress: without the scope no private comp leaves, a colleague's never does, and the value does not move", () => {
  const rep = sampleReport();
  const own = sale(600, 2400000, 22000, "2026-04-04", { source_type: "broker_vault", private: true, address: "77 Secret Ln, Boise, ID 83702" });
  const firm = sale(700, 2100000, 20000, "2026-02-02", { source_type: "broker_vault", private: true, firm: "Acme Realty", address: "88 Hidden Ct, Boise, ID 83702" });
  rep.comps.push(own, firm);
  const valued = BULK.valueFromReport(rep, { propertyType: "Industrial", address: CTX.address, asOf: Date.parse("2026-07-01") });

  const hidden = MCP.egressReport(rep, { keepOwn: false });
  assert.equal(hidden.comps.filter((c) => c.private).length, 0);
  assert.equal(hidden.locked_basis.length, 2);
  assert.ok(!JSON.stringify(hidden.locked_basis).includes("Secret"), "a basis row carries no address");
  const out = MCP.shapeReport({ report: rep, shown: hidden, valued, ctx: CTX });
  const text = JSON.stringify(out);
  assert.ok(!text.includes("Secret Ln") && !text.includes("Hidden Ct"));
  assert.deepEqual(out.data.private, { count: 2, included: 0 });
  assert.match(out.summary, /2 of the comps counted are private/);

  const kept = MCP.egressReport(rep, { keepOwn: true });
  const withScope = MCP.shapeReport({ report: rep, shown: kept, valued, ctx: CTX });
  const text2 = JSON.stringify(withScope);
  assert.ok(text2.includes("77 Secret Ln"), "the member's own comp, with the scope");
  assert.ok(!text2.includes("Hidden Ct"), "a colleague's comp is anonymized whatever the scope");
  assert.deepEqual(withScope.data.private, { count: 2, included: 1 });

  assert.deepEqual(out.data.value, withScope.data.value, "only the rows change; the figure counts every comp");
  assert.equal(MCP.egressReport(sampleReport(), {}).comps.length, 5);
  const plain = sampleReport();
  assert.equal(MCP.egressReport(plain, {}), plain, "nothing hidden, the same object");
});

test("at most 25 comps are listed, and the count says how many there were", () => {
  const rep = sampleReport();
  rep.comps = Array.from({ length: 30 }, (_, i) => sale(i + 1, 1000000 + i * 1000, 10000, "2026-01-01"));
  const { data } = MCP.shapeReport({ report: rep, shown: rep, valued: null, ctx: CTX });
  assert.equal(data.comps.length, MCP.MAX_COMPS_OUT);
  assert.equal(data.comps_total, 30);
});

test("a search still running is answered with how to join it", () => {
  const r = MCP.runningResult({ address: "1 A St, Boise, ID", propertyType: "Office", retryAfterSeconds: 2 });
  assert.equal(r.data.status, "running");
  assert.equal(r.data.retry_after_seconds, 5, "never less than five seconds");
  assert.match(r.data.message, /Call run_comp_report again with the same inputs; it joins the search in progress at no extra cost/);
});

// --- collateral and bulk ----------------------------------------------------------------

test("shapeCollateral carries the module's own sentences and the pre-screen words", () => {
  const value = { low: 1800000, likely: 2000000, high: 2200000 };
  const s = COLLATERAL.summarize({ loan: 1500000, price: 1900000, limitPct: 75, value });
  const d = COLLATERAL.describe(s, {});
  const { data, summary } = MCP.shapeCollateral({ s, d, compsOnly: null, address: "1 A St, Boise, ID" });
  assert.equal(data.verdict, s.verdict);
  assert.equal(data.limit_pct, 75);
  assert.equal(data.scenarios.length, 3);
  assert.equal(data.scenarios[1].key, "likely");
  assert.equal(data.required_value, 2000000);
  assert.deepEqual(data.sentences, d.read);
  assert.ok(data.note.includes(MCP.PRESCREEN));
  assert.ok(summary.includes(MCP.PRESCREEN));
  assert.equal(MCP.PRESCREEN, "a pre-screen against an automated estimate, not an appraisal and not a bank evaluation");
});

test("shapeBulk: a row opens as recent:<id>, and the run says where it stands", () => {
  const job = { status: "running", label: "Q3", property_type: "Industrial", total: 3, done_count: 1, created_at: "2026-12-03T00:00:00Z" };
  const items = [
    { position: 1, address: "1 A St", status: "done", value_low: 1, value_likely: 2000000, value_high: 3, recent_item_id: "0b6e2f5c-1c1d-4a8e-9f00-3a2b1c0d9e8f" },
    { position: 2, address: "2 B St", status: "queued" },
    { position: 3, address: "3 C St", status: "queued" },
  ];
  const { data, summary } = MCP.shapeBulk({ job, items, progress: { left_ms: 90000 } });
  assert.equal(data.kind, "bulk");
  assert.equal(data.bulk.rows[0].ref, "recent:0b6e2f5c-1c1d-4a8e-9f00-3a2b1c0d9e8f");
  assert.equal(data.bulk.rows[1].ref, null);
  assert.equal(data.bulk.valued, 1);
  assert.equal(data.bulk.seconds_left, 90);
  assert.match(summary, /1 of 3 done/);
});

// --- the member's own comps -----------------------------------------------------------------

test("MCP_COMP_FIELDS is an allowlist inside vault-api's contract, without notes or plumbing", () => {
  for (const f of MCP.MCP_COMP_FIELDS) assert.ok(VAULTAPI.PUBLIC_COMP_FIELDS.includes(f), f);
  for (const f of ["user_id", "upload_id", "address_key", "dedupe_key", "notes", "lat", "lng", "facts", "review"]) {
    assert.ok(!MCP.MCP_COMP_FIELDS.includes(f), f);
  }
  const picked = MCP.pickCompFields({ id: "x", address: "1 A St", notes: "seller was desperate", user_id: "u", upload_id: "p", price: 5 });
  assert.deepEqual(picked, { id: "x", address: "1 A St", price: 5 });
});

// --- the words -----------------------------------------------------------------------------

test("no copy claims accuracy, names a retired surface, or says we are a broker", () => {
  const rep = sampleReport();
  const valued = BULK.valueFromReport(rep, { propertyType: "Industrial", address: CTX.address });
  const ledValued = { ...valued, comps_likely: 1, own_sale: { anchored: true, weight: 0.9, price: 1, date: "2025-01" } };
  const copy = [
    MCP.INSTRUCTIONS, MCP.DISCLAIMER, MCP.PRESCREEN,
    ...MCP.TOOLS.flatMap((t) => [t.title, t.description, JSON.stringify(t.inputSchema), JSON.stringify(t.outputSchema)]),
    MCP.runningResult({ address: "a", propertyType: "b" }).summary,
    JSON.stringify(MCP.shapeReport({ report: rep, shown: rep, valued, ctx: CTX })),
    JSON.stringify(MCP.shapeReport({ report: rep, shown: rep, valued: ledValued, ctx: CTX })),
    ...["starting", "searching", "writing", "retrying", "joined"].map((phase) => MCP.progressMessage({ phase, searches: 2, comps: 3 })),
  ].join("\n");
  assert.doesNotMatch(copy, /accura/i);
  assert.doesNotMatch(copy, /workspace|vault|watchlist/i);
  assert.doesNotMatch(copy, /\b(we are|is) a (licensed )?broker\b/i);
  assert.doesNotMatch(copy, /\bis an appraisal\b/i);
  assert.match(MCP.INSTRUCTIONS, /not a broker or an appraiser/);
});

// --- the stream ------------------------------------------------------------------------------

test("progress says a phase and counts, never an address, a price or a query", () => {
  let s = null;
  const events = [
    { phase: "start", query: "100 Secret Ln Boise industrial sales" },
    { phase: "search", n: 2, query: "100 Secret Ln" },
    { phase: "comp", n: 3, address: "77 Hidden Ct", price: "$2,400,000" },
    { phase: "writing" },
  ];
  const said = [];
  for (const e of events) {
    s = MCP.trackProgress(s, e);
    said.push(MCP.progressMessage(s));
  }
  const all = said.join(" | ");
  assert.doesNotMatch(all, /Secret|Hidden|2,400,000/);
  assert.match(said[1], /2 searches so far/);
  assert.match(said[3], /3 comps found so far/);
  assert.equal(JSON.stringify(s).includes("Secret"), false, "the state holds no text from an event");

  const a = MCP.progressFigures(0, 10, 45);
  assert.deepEqual(a, { progress: 10, total: 45 });
  const b = MCP.progressFigures(60, 50, 45);
  assert.equal(b.progress, 60, "progress never goes back");
  assert.ok(b.total >= b.progress + 5, "total stays ahead once a search runs long");
});

test("the stream's frames: every one is `event: message`, the keepalive is a comment", () => {
  const f = MCP.sseFrame({ jsonrpc: "2.0", id: 1, result: {} });
  assert.ok(f.startsWith("event: message\ndata: "));
  assert.ok(f.endsWith("\n\n"));
  assert.deepEqual(JSON.parse(f.slice("event: message\ndata: ".length)), { jsonrpc: "2.0", id: 1, result: {} });
  assert.ok(MCP.SSE_KEEPALIVE.startsWith(":"));
  assert.ok(MCP.SSE_PREAMBLE.startsWith(":") && MCP.SSE_PREAMBLE.length > 2048);

  assert.equal(MCP.wantsStream("application/json, text/event-stream", { _meta: { progressToken: "t1" } }), true);
  assert.equal(MCP.wantsStream("application/json", { _meta: { progressToken: "t1" } }), false);
  assert.equal(MCP.wantsStream("application/json, text/event-stream", {}), false, "no token, plain JSON");
  const n = MCP.progressNotification("t1", 5, 45, "Searching the web");
  assert.equal(n.method, "notifications/progress");
  assert.deepEqual(n.params, { progressToken: "t1", progress: 5, total: 45, message: "Searching the web" });
  assert.equal("id" in n, false, "a notification carries no id");
});
