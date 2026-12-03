// The Claude connector's six tools, actually running: a real server.js against
// the stand-in database and a stub search provider, called the way Claude
// calls them (POST /mcp, JSON-RPC, a bearer token).
//
// WHY THIS EXISTS. mcp.test.js proves what a tool may SAY; mcp-run.test.js
// proves the door (OAuth, the 401s). Neither can prove the part where a
// mistake costs money or a member's privacy: that a call from Claude reads the
// plan afresh, buys one search and not two, never hands Anthropic another
// member's comps or a loan figure, and keeps its limits. Those are wiring, and
// wiring is only proved by running it.
//
// NOTHING HERE REACHES A REAL VENDOR: the stub answers every search (its
// comps cite loopnet.com, which link-check.js never fetches), the stand-in
// answers every read, and the tokens are seeded as hashes the way the token
// endpoint stores them.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const shared = require("./helpers/boot");
const fake = require("./helpers/fake-supabase");
const MCP = require("../mcp.js");
const { reportIdFor } = require("../report-id.js");

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const YEAR_OUT = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
const DAY_AGO = (n) => new Date(Date.now() - n * 24 * 3600 * 1000).toISOString();
const SITE = "https://compninja.co";
const CLIENT = "cnmcp_client_TOOLSTOOLSTOOLSTOOLS00";

const PAT = { id: "aaaaaaaa-0000-4000-8000-000000000001", email: "pat@brokerage.example", name: "Pat" };
const OTHER = { id: "aaaaaaaa-0000-4000-8000-000000000002", email: "olive@otherfirm.example", name: "Olive" };
const FREE = { id: "aaaaaaaa-0000-4000-8000-000000000003", email: "fran@free.example", name: "Fran" };
const LAPSED = { id: "aaaaaaaa-0000-4000-8000-000000000004", email: "lou@lapsed.example", name: "Lou" };
const TRIAL = { id: "aaaaaaaa-0000-4000-8000-000000000005", email: "tri@trial.example", name: "Tri" };

const PROP_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const OTHER_RECENT = "bbbbbbbb-0000-4000-8000-000000000002";
const OTHER_BULK = "bbbbbbbb-0000-4000-8000-000000000003";

// Figures that must never be stored or logged anywhere: a loan, a price and a
// limit typed into Claude, and the private finances on a saved property.
const LOAN = 7654321;
const PRICE = 8765432;
const SAVED_NOI = 4444333;
const SAVED_LOAN = 5555111;

// The report the stub search returns (bulk-run.test.js's, for its reasons).
function reportFor() {
  const sale = (n, price, size, date) => ({
    address: `${n} Warehouse Way, Boise, ID 83702`,
    date, transaction: "Sale",
    size_sqft: String(size), price_or_rate: `$${price.toLocaleString("en-US")}`,
    source_type: "public_record",
    source_url: "https://www.loopnet.com/Listing/example",
    notes: "Arms-length sale.",
  });
  return {
    summary: "Industrial sales near the subject have been steady.",
    value_drivers: ["Vacancy is tight.", "Rents are rising."],
    market_trend: "Prices up modestly year over year.",
    market_cap_rate_range: "6.0% - 6.75%",
    annual_price_trend_pct: 3,
    subject_size_sqft: "20000",
    subject_size_source: "county records",
    subject_lat: 43.6150,
    subject_lng: -116.2023,
    comps: [
      sale(100, 1900000, 20000, "2026-05-10"),
      sale(200, 2050000, 20500, "2026-03-02"),
      sale(300, 1750000, 19000, "2025-12-14"),
      sale(400, 2200000, 21000, "2026-06-20"),
      sale(500, 1980000, 20200, "2026-01-08"),
    ],
  };
}

// A gate the stub waits on: hold() keeps every search running until free().
function gate() {
  let open = null;
  let release = () => {};
  return {
    hold() { open = new Promise((r) => { release = r; }); },
    free() { release(); open = null; },
    wait: () => open,
  };
}

async function startStubProvider(g) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", async () => {
      calls.push({ at: Date.now() });
      const w = g.wait();
      if (w) await w;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        stop_reason: "end_turn",
        usage: { input_tokens: 1000, output_tokens: 500 },
        content: [{ type: "text", text: JSON.stringify(reportFor()) }],
      }));
    });
  });
  await new Promise((r) => server.listen(0, r));
  return {
    url: `http://localhost:${server.address().port}/v1/messages`,
    calls,
    stop: () => new Promise((r) => server.close(r)),
  };
}

// A vault comp as the upload path stores it.
function vaultComp(user, over) {
  const address = over.address;
  const deal_date = over.deal_date || "2026-04-01";
  return {
    id: crypto.randomUUID(), user_id: user.id, upload_id: null, property_id: null,
    address, address_key: address.toLowerCase(), market: "Boise, ID",
    property_type: "Industrial", transaction: "sale", deal_date,
    price: 1960000, size_sqft: 20000, price_per_sqft: 98, published: false,
    dedupe_key: address.toLowerCase() + "|" + deal_date,
    notes: "Off-market, client confidential.",
    ...over,
  };
}

function storedPayload(address, extraMeta) {
  return {
    meta: {
      address, type: "Industrial", note: "", months: 24, txFocus: "both",
      generatedAt: DAY_AGO(2),
      subject: { sizeMin: 20000, sizeMax: 20000, priceMin: null, priceMax: null, noi: SAVED_NOI, capRate: null, details: {} },
      assumptions: { debt: { loanAmount: SAVED_LOAN, purchasePrice: 6666222, ltvLimitPct: 75 } },
      curation: null,
      ...(extraMeta || {}),
    },
    data: reportFor(),
  };
}

function shareRow(id, owner, over) {
  return {
    id, user_id: owner.id, visibility: "invited", include_private: false,
    revoked_at: null, created_at: DAY_AGO(3), org_id: null,
    payload: storedPayload(over.address || "300 Front St, Boise, ID 83702"),
    ...over,
  };
}

async function bootTools({ env, extraUsers } = {}) {
  const grants = [];
  const tokens = [];
  // A token as the token endpoint stores it: hashed, on a live grant.
  const mint = (user, scope) => {
    const raw = "cnmcp_at_" + crypto.randomBytes(32).toString("base64url");
    const gid = crypto.randomUUID();
    grants.push({ id: gid, user_id: user.id, client_id: CLIENT, scope, created_at: DAY_AGO(1), expires_at: YEAR_OUT, revoked_at: null, last_used_at: null });
    tokens.push({
      id: crypto.randomUUID(), grant_id: gid, user_id: user.id, client_id: CLIENT,
      access_hash: sha256(raw), refresh_hash: sha256("cnmcp_rt_" + crypto.randomBytes(32).toString("base64url")),
      resource: SITE + "/mcp", access_expires_at: YEAR_OUT, refresh_expires_at: YEAR_OUT,
      revoked_at: null, rotated_at: null, created_at: DAY_AGO(1),
    });
    return raw;
  };
  const toPat = shareRow("shPat001", OTHER, {});
  const tables = {
    users: [PAT, OTHER, FREE, LAPSED, ...(extraUsers || [])].map((u) => ({
      pro_tester: false, vault_beta: false, email_verified_at: DAY_AGO(300), created_at: DAY_AGO(400), ...u,
    })),
    subscriptions: [
      { user_id: PAT.id, plan: "pro_monthly", status: "active", current_period_end: YEAR_OUT, cancel_at_period_end: false },
      { user_id: OTHER.id, plan: "pro_monthly", status: "active", current_period_end: YEAR_OUT, cancel_at_period_end: false },
      { user_id: LAPSED.id, plan: "pro_monthly", status: "cancelled", current_period_end: DAY_AGO(60), cancel_at_period_end: true },
    ],
    mcp_clients: [{ client_id: CLIENT, secret_hash: null, auth_method: "none", client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], created_at: DAY_AGO(2), last_used_at: DAY_AGO(1) }],
    mcp_grants: grants, mcp_tokens: tokens, mcp_codes: [], mcp_calls: [],
    bulk_jobs: [{
      id: OTHER_BULK, user_id: OTHER.id, property_type: "Industrial", months: 24, note: "", label: "Olive's run",
      status: "done", total: 1, done_count: 1, created_at: DAY_AGO(1), finished_at: DAY_AGO(1), heartbeat_at: DAY_AGO(1),
    }],
    bulk_job_items: [],
    portfolio_items: [{
      id: PROP_ID, user_id: PAT.id, address: "1500 W Main St, Boise, ID 83702", property_type: "Industrial",
      verified_key: "", snapshots: [], created_at: DAY_AGO(5), updated_at: DAY_AGO(5),
      payload: storedPayload("1500 W Main St, Boise, ID 83702"),
    }],
    recent_searches: [{
      id: OTHER_RECENT, user_id: OTHER.id, address: "9 Olive Way, Boise, ID 83702", property_type: "Industrial",
      verified_key: "", created_at: DAY_AGO(1), updated_at: DAY_AGO(1), payload: storedPayload("9 Olive Way, Boise, ID 83702"),
    }],
    broker_comps: [
      vaultComp(PAT, { address: "88 Secret Ln, Boise, ID 83702" }),
      vaultComp(PAT, { address: "12 Lease Ct, Boise, ID 83702", transaction: "lease", price: null, price_per_sqft: null, rent_psf: 1.1, rent_basis: "monthly", rent_psf_yr: 13.2 }),
      vaultComp(PAT, { address: "40 Elsewhere Rd, Meridian, ID 83642", market: "Meridian, ID" }),
      vaultComp(OTHER, { address: "777 Other Broker Rd, Boise, ID 83702" }),
    ],
    broker_properties: [], broker_uploads: [],
    shared_reports: [
      toPat,
      shareRow("shElse001", OTHER, { address: "301 Front St, Boise, ID 83702" }),
      shareRow("shGone001", OTHER, { visibility: "public", revoked_at: DAY_AGO(1) }),
      shareRow("shMine001", PAT, { visibility: "public", payload: storedPayload("55 Own Share Ave, Boise, ID 83702") }),
    ],
    // listSharesForViewer asks PostgREST to embed the share; the stand-in
    // returns rows as stored, so the embed is seeded as PostgREST answers it.
    report_viewers: [
      { share_id: "shPat001", email: PAT.email, invited_at: DAY_AGO(3), first_viewed_at: null, shared_reports: { ...toPat } },
      { share_id: "shElse001", email: "someone@else.example", invited_at: DAY_AGO(3), first_viewed_at: null },
    ],
    comp_corpus: [], search_cache: [], analytics_events: [], comp_submissions: [],
    subject_sizes: [], market_pages: [], sessions: [],
  };
  const db = await fake.start({ tables });
  const g = gate();
  const stub = await startStubProvider(g);
  const srv = await shared.boot({
    ACCOUNT_WALL: "off",
    PRO_ENABLED: "on",
    SUPABASE_URL: db.url,
    SUPABASE_SERVICE_KEY: "service-key",
    SITE_URL: SITE,
    MCP: "on",
    SEARCH_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "test-key-not-a-real-one",
    STREAM_ANTHROPIC: "off",
    SEARCH_API_URL: stub.url,
    ...(env || {}),
  });
  return {
    db, srv, stub, tables, gate: g, mint,
    stop: async () => { g.free(); srv.stop(); await stub.stop(); await db.stop(); },
  };
}

// Calls /mcp as Claude does, and keeps every body it read for the last check.
function client(base) {
  const seen = [];
  let n = 100;
  async function post(token, body, headers) {
    const r = await fetch(base + "/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(headers || {}),
      },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    seen.push(text);
    return { status: r.status, text, type: r.headers.get("content-type") || "" };
  }
  async function call(token, name, args, meta) {
    const id = ++n;
    const r = await post(token, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) } });
    assert.equal(r.status, 200, r.text);
    const j = JSON.parse(r.text);
    assert.equal(j.id, id);
    return { ...j, text: r.text, sc: j.result ? j.result.structuredContent : null };
  }
  // A search answers "running" past the wait; calling again joins it.
  async function callUntilDone(token, name, args, { tries = 60 } = {}) {
    for (let i = 0; i < tries; i++) {
      const r = await call(token, name, args);
      if (!(r.sc && r.sc.status === "running")) return r;
      await new Promise((res) => setTimeout(res, 250));
    }
    throw new Error(`${name} never finished`);
  }
  return { post, call, callUntilDone, seen };
}

function frames(text) {
  return text.split("\n\n")
    .map((b) => b.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join(""))
    .filter(Boolean)
    .map((s) => JSON.parse(s));
}

async function until(cond, message, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (cond()) return;
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const A = "1201 W Idaho St, Boise, ID 83702";
const B = "900 N Cole Rd, Boise, ID 83704";
const C = "500 S Capitol Blvd, Boise, ID 83702";

test("the connector's tools, end to end", async (t) => {
  const ctx = await bootTools();
  t.after(() => ctx.stop());
  const { srv, stub, tables, mint } = ctx;
  const { call, post, seen } = client(srv.base);

  const patReports = mint(PAT, "reports");
  const patPrivate = mint(PAT, "reports private_comps");
  const otherPrivate = mint(OTHER, "reports private_comps");
  const freeTok = mint(FREE, "reports private_comps");
  const lapsedTok = mint(LAPSED, "reports");
  const searches = () => stub.calls.length;
  const ledger = (uid) => tables.mcp_calls.filter((r) => r.user_id === uid);

  await t.test("a free or lapsed account is refused, with a result, and nothing is searched", async (t) => {
    for (const tok of [freeTok, lapsedTok]) {
      const r = await call(tok, "run_comp_report", { address: A, property_type: "Industrial" });
      assert.equal(r.result.isError, true);
      assert.match(r.sc.error, /part of Pro/);
      assert.equal(r.sc.disclaimer, MCP.DISCLAIMER, "a refusal carries the envelope too");
    }
    assert.equal(searches(), 0, "no search was bought");
    await until(() => ledger(FREE.id).length && ledger(LAPSED.id).length, "the refusals were not ledgered");
    for (const row of [...ledger(FREE.id), ...ledger(LAPSED.id)]) {
      assert.equal(row.billed, false);
      assert.equal(row.ok, false);
    }
    // A plan that lapsed also hides the comp list, private_comps scope or not.
    const list = JSON.parse((await post(freeTok, { jsonrpc: "2.0", id: 1, method: "tools/list" })).text);
    assert.ok(!list.result.tools.some((x) => x.name === "list_my_comps"));
  });

  let patRecentRef = null;
  await t.test("run_comp_report: one search, the envelope, a recent and a billed ledger row", async (t) => {
    const r = await call(patReports, "run_comp_report", { address: A, property_type: "Industrial" });
    assert.ok(!r.result.isError, r.text);
    assert.equal(searches(), 1);
    const sc = r.sc;
    assert.equal(sc.status, "done");
    assert.equal(sc.disclaimer, MCP.DISCLAIMER);
    assert.equal(sc.report_id, reportIdFor({ address: A, type: "Industrial" }));
    assert.ok(!Number.isNaN(Date.parse(sc.as_of)));
    assert.ok(sc.value && sc.value.likely > 1500000 && sc.value.likely < 2500000, JSON.stringify(sc.value));
    assert.equal(sc.value.basis, "comps");
    assert.equal(sc.lookback_months, 24, "the type's own window, as the page runs it");
    assert.ok(sc.comps.length >= 5);
    for (const c of sc.comps.filter((x) => !x.private)) {
      assert.equal(c.source, "Public record");
      assert.equal(c.source_url, "https://www.loopnet.com/Listing/example");
    }
    assert.match(r.result.content[0].text, /not an appraisal/);
    // The member's own Boise comps (a sale and a lease) blended into the
    // report, and left as a count: this grant never ticked the private box.
    assert.deepEqual(sc.private, { count: 2, included: 0 });
    assert.match(r.result.content[0].text, /2 of the comps counted are private and are not listed/);
    for (const a of ["88 Secret Ln", "12 Lease Ct"]) {
      assert.ok(!r.text.includes(a), "an unticked grant never carries a private address");
    }
    assert.ok(!r.text.includes("777 Other Broker"), "another member's comp is never in it");
    // Filed as a recent, reopenable on the page.
    const recents = tables.recent_searches.filter((x) => x.user_id === PAT.id);
    assert.equal(recents.length, 1);
    assert.equal(sc.ref, "recent:" + recents[0].id);
    assert.equal(sc.open_url, `${SITE}/?recent=${recents[0].id}`);
    patRecentRef = sc.ref;
    assert.ok(tables.search_cache.length >= 1, "cached like any search");
    const rows = ledger(PAT.id).filter((x) => x.tool === "run_comp_report");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].billed, true);
    assert.equal(rows[0].ok, true);
    assert.equal(rows[0].report_id, sc.report_id);
  });

  await t.test("the private-comps grant lists the member's own comp, joining the same search", async (t) => {
    const r = await call(patPrivate, "run_comp_report", { address: A, property_type: "Industrial" });
    assert.ok(!r.result.isError, r.text);
    assert.equal(searches(), 1, "joined: no second search");
    const own = r.sc.comps.filter((c) => c.private);
    assert.deepEqual(own.map((c) => c.address).sort(), ["12 Lease Ct, Boise, ID 83702", "88 Secret Ln, Boise, ID 83702"]);
    assert.ok(own.every((c) => c.source === "Your comp" && c.source_type === "broker_vault"));
    assert.deepEqual(r.sc.private, { count: 2, included: 2 });
    assert.ok(!r.text.includes("Meridian"), "a comp in another market was never blended");
    assert.ok(!r.text.includes("777 Other Broker"));
    assert.ok(!r.text.includes("client confidential"), "a vault note never leaves");
    // The joiner's row is written as it answers, not before.
    await until(() => ledger(PAT.id).filter((x) => x.tool === "run_comp_report").length === 2, "the joiner was not ledgered");
    const rows = ledger(PAT.id).filter((x) => x.tool === "run_comp_report");
    assert.equal(rows.filter((x) => x.billed).length, 1, "the joiner's row is not billed");
  });

  await t.test("another member's run comes from the cache, free, with their own comp and never Pat's", async (t) => {
    const r = await call(otherPrivate, "run_comp_report", { address: A, property_type: "Industrial" });
    assert.ok(!r.result.isError, r.text);
    assert.equal(searches(), 1, "a cache hit buys nothing");
    assert.equal(r.sc.served_from_cache, true);
    assert.ok(r.text.includes("777 Other Broker Rd"), "Olive's own comp, on her private-comps grant");
    assert.ok(!r.text.includes("88 Secret Ln"), "Pat's comp never reaches Olive");
    await until(() => ledger(OTHER.id).length, "Olive's call was not ledgered");
    assert.equal(ledger(OTHER.id)[0].billed, false);
  });

  await t.test("two identical calls at once share one search", async (t) => {
    ctx.gate.hold();
    const before = searches();
    const both = Promise.all([
      call(patReports, "run_comp_report", { address: B, property_type: "Industrial" }),
      call(patReports, "run_comp_report", { address: B, property_type: "Industrial" }),
    ]);
    await until(() => searches() > before, "the search never started");
    await new Promise((r) => setTimeout(r, 300));
    ctx.gate.free();
    const [one, two] = await both;
    assert.ok(!one.result.isError && !two.result.isError);
    assert.equal(searches(), before + 1);
    assert.equal(one.sc.report_id, two.sc.report_id);
    const id = reportIdFor({ address: B, type: "Industrial" });
    await until(() => ledger(PAT.id).filter((x) => x.report_id === id).length === 2, "both calls ledgered");
    assert.equal(ledger(PAT.id).filter((x) => x.report_id === id && x.billed).length, 1);
  });

  await t.test("with a progress token the answer streams: rising notices, then the result", async (t) => {
    ctx.gate.hold();
    const before = searches();
    const pending = post(patReports, {
      jsonrpc: "2.0", id: 9001, method: "tools/call",
      params: { name: "run_comp_report", arguments: { address: C, property_type: "Industrial" }, _meta: { progressToken: "p-1" } },
    });
    await until(() => searches() > before, "the search never started");
    await new Promise((r) => setTimeout(r, 1200));
    ctx.gate.free();
    const r = await pending;
    assert.equal(r.status, 200);
    assert.match(r.type, /text\/event-stream/);
    const fr = frames(r.text);
    const notes = fr.filter((f) => f.method === "notifications/progress");
    assert.ok(notes.length >= 1, r.text.slice(0, 400));
    for (const n of notes) {
      assert.equal(n.params.progressToken, "p-1");
      assert.ok(!JSON.stringify(n).includes("Capitol"), "a notice never names the address");
    }
    for (let i = 1; i < notes.length; i++) assert.ok(notes[i].params.progress > notes[i - 1].params.progress, "progress only rises");
    const last = fr[fr.length - 1];
    assert.equal(last.id, 9001);
    assert.equal(last.result.structuredContent.status, "done");
    // Without a token, the same Accept header gets plain JSON (every call above).
  });

  await t.test("get_report reopens the member's own reports, scrubbed, and nobody else's", async (t) => {
    const before = searches();
    const recent = await call(patReports, "get_report", { ref: patRecentRef });
    assert.ok(!recent.result.isError, recent.text);
    assert.equal(recent.sc.kind, "report");
    assert.ok(recent.sc.value && recent.sc.value.likely > 0);
    assert.equal(recent.sc.ref, patRecentRef);

    const prop = await call(patReports, "get_report", { ref: "property:" + PROP_ID });
    assert.ok(!prop.result.isError, prop.text);
    assert.equal(prop.sc.address, "1500 W Main St, Boise, ID 83702");
    for (const secret of [SAVED_NOI, SAVED_LOAN, 6666222]) {
      assert.ok(!prop.text.includes(String(secret)), `a saved private figure (${secret}) left`);
    }

    const share = await call(patReports, "get_report", { ref: "share:shPat001" });
    assert.ok(!share.result.isError, share.text);
    assert.equal(share.sc.open_url, `${SITE}/r/shPat001`);
    assert.ok(!share.text.includes(String(SAVED_LOAN)));

    const notMine = await call(patReports, "get_report", { ref: "share:shElse001" });
    assert.equal(notMine.result.isError, true);
    assert.match(notMine.sc.error, /specific people/);
    const gone = await call(patReports, "get_report", { ref: "share:shGone001" });
    assert.match(gone.sc.error, /turned off/);
    for (const ref of ["recent:" + OTHER_RECENT, "bulk:" + OTHER_BULK]) {
      const r = await call(patReports, "get_report", { ref });
      assert.equal(r.result.isError, true, ref);
      assert.match(r.sc.error, /No report with that ref/, ref);
      assert.ok(!r.text.includes("Olive"), ref);
    }
    const bad = await call(patReports, "get_report", { ref: "recent:not-a-uuid" });
    assert.match(bad.sc.error, /not one CompNinja made/);
    assert.equal(searches(), before, "reading a report never searches");
  });

  await t.test("collateral_check answers, and the loan figures are stored and logged nowhere", async (t) => {
    const r = await call(patReports, "collateral_check", {
      report_ref: patRecentRef, loan_amount: LOAN, purchase_price: PRICE, ltv_limit_pct: 75,
    });
    assert.ok(!r.result.isError, r.text);
    assert.equal(typeof r.sc.verdict, "string");
    assert.equal(r.sc.limit_pct, 75);
    assert.match(r.sc.note, /not an appraisal/);
    assert.equal(r.sc.disclaimer, MCP.DISCLAIMER);
    await until(() => ledger(PAT.id).some((x) => x.tool === "collateral_check"), "not ledgered");
    await new Promise((res) => setTimeout(res, 200));
    const dump = JSON.stringify(tables);
    const err = srv.stderr();
    for (const v of [String(LOAN), String(PRICE), LOAN.toLocaleString("en-US"), PRICE.toLocaleString("en-US")]) {
      assert.ok(!dump.includes(v), `${v} was stored`);
      assert.ok(!err.includes(v), `${v} was logged`);
    }
    const row = ledger(PAT.id).find((x) => x.tool === "collateral_check");
    assert.deepEqual(Object.keys(row).sort(), ["billed", "created_at", "grant_id", "id", "ok", "report_id", "tool", "user_id"]);
    const bulkRef = await call(patReports, "collateral_check", { report_ref: "bulk:" + OTHER_BULK, loan_amount: LOAN });
    assert.equal(bulkRef.result.isError, true);
  });

  await t.test("list_reports lists the member's own things and what was shared with them, only", async (t) => {
    const r = await call(patReports, "list_reports", {});
    assert.ok(!r.result.isError, r.text);
    const refs = r.sc.items.map((x) => x.ref);
    assert.ok(refs.includes(patRecentRef));
    assert.ok(refs.includes("property:" + PROP_ID));
    assert.ok(refs.includes("share:shPat001"), "shared with Pat");
    assert.ok(refs.includes("share:shMine001"), "shared by Pat");
    for (const not of ["recent:" + OTHER_RECENT, "bulk:" + OTHER_BULK, "share:shElse001", "share:shGone001"]) {
      assert.ok(!refs.includes(not), not);
    }
    assert.deepEqual(r.sc.unavailable, []);
    const q = await call(patReports, "list_reports", { query: "front st" });
    assert.deepEqual(q.sc.items.map((x) => x.ref), ["share:shPat001"]);
    const one = await call(patReports, "list_reports", { source: "properties" });
    assert.deepEqual(one.sc.items.map((x) => x.ref), ["property:" + PROP_ID]);
  });

  await t.test("list_my_comps: the member's own book, on the private-comps grant only", async (t) => {
    const r = await call(patPrivate, "list_my_comps", { market: "boise, id", transaction: "sale" });
    assert.ok(!r.result.isError, r.text);
    assert.equal(r.sc.market, "Boise, ID");
    assert.deepEqual(r.sc.comps.map((c) => c.address), ["88 Secret Ln, Boise, ID 83702"]);
    assert.ok(!r.text.includes("777 Other Broker"));
    assert.ok(!r.text.includes("client confidential"), "notes never leave");
    for (const c of r.sc.comps) {
      for (const k of Object.keys(c)) assert.ok(MCP.MCP_COMP_FIELDS.includes(k), k);
    }
    const all = await call(patPrivate, "list_my_comps", {});
    assert.equal(all.sc.total, 3);
    const hidden = await call(patReports, "list_my_comps", {});
    assert.deepEqual(hidden.error, { code: -32602, message: "Unknown tool." }, "an unticked grant does not have the tool");
  });

  await t.test("bulk_value starts one run, refuses a second, and get_report follows it", async (t) => {
    ctx.gate.hold();
    const r = await call(patReports, "bulk_value", {
      addresses: ["1 Alpha St, Boise, ID 83702", "2 Beta St, Boise, ID 83702"], property_type: "Industrial", label: "From Claude",
    });
    assert.ok(!r.result.isError, r.text);
    assert.equal(r.sc.total, 2);
    assert.match(r.sc.ref, /^bulk:/);
    assert.equal(r.sc.open_url, `${SITE}/bulk`);
    assert.ok(r.sc.estimated_minutes >= 1);
    const job = tables.bulk_jobs.find((j) => j.user_id === PAT.id);
    assert.ok(job);
    assert.equal(job.label, "From Claude");
    const again = await call(patReports, "bulk_value", { addresses: ["3 Gamma St, Boise, ID 83702"], property_type: "Industrial" });
    assert.equal(again.result.isError, true);
    assert.match(again.sc.error, /already going/);
    assert.equal(again.sc.ref, r.sc.ref, "it points at the run in progress");
    ctx.gate.free();
    let done = null;
    for (let i = 0; i < 120 && !done; i++) {
      const g = await call(patReports, "get_report", { ref: r.sc.ref });
      if (g.sc.bulk && g.sc.bulk.status !== "running") done = g;
      else await new Promise((res) => setTimeout(res, 100));
    }
    assert.ok(done, "the run never finished");
    assert.equal(done.sc.kind, "bulk");
    assert.equal(done.sc.bulk.done, 2);
    assert.ok(done.sc.bulk.rows.every((x) => x.value_likely > 0 && /^recent:/.test(x.ref)));
  });

  await t.test("no response ever carries a token", async (t) => {
    for (const body of seen) assert.ok(!/cnmcp_(at|rt)_/.test(body));
  });
});

test("the connector's limits: the wait, the daily searches, the site cap and the bulk ceiling", async (t) => {
  const ctx = await bootTools({
    env: {
      MCP_REPORT_WAIT_SECONDS: "1",
      MCP_DAILY_SEARCHES: "1",
      DAILY_SEARCH_CAP: "1",
      PRO_TRIAL_DAYS: "30",
      BULK_DAILY_ADDRESSES: "1",
    },
    extraUsers: [{ ...TRIAL, created_at: DAY_AGO(1) }],
  });
  t.after(() => ctx.stop());
  const { srv, stub, tables, mint } = ctx;
  const { call, callUntilDone } = client(srv.base);
  const pat = mint(PAT, "reports");
  const trial = mint(TRIAL, "reports");
  const searches = () => stub.calls.length;

  let ref = null;
  await t.test("a search past the wait answers running; calling again joins it at no cost", async (t) => {
    ctx.gate.hold();
    const first = await call(pat, "run_comp_report", { address: A, property_type: "Industrial" });
    assert.ok(!first.result.isError, first.text);
    assert.equal(first.sc.status, "running");
    assert.equal(first.sc.report_id, reportIdFor({ address: A, type: "Industrial" }));
    ctx.gate.free();
    const done = await callUntilDone(pat, "run_comp_report", { address: A, property_type: "Industrial" });
    assert.equal(done.sc.status, "done");
    assert.equal(searches(), 1);
    ref = done.sc.ref;
    const billed = tables.mcp_calls.filter((x) => x.user_id === PAT.id && x.billed);
    assert.equal(billed.length, 1, "the search's own row, written when it ended");
  });

  await t.test("MCP_DAILY_SEARCHES refuses a new search, never a report already held", async (t) => {
    const r = await callUntilDone(pat, "run_comp_report", { address: B, property_type: "Industrial" });
    assert.equal(r.result.isError, true, r.text);
    assert.match(r.sc.error, /daily limit/);
    assert.equal(searches(), 1, "refused before anything was billed");
    const again = await callUntilDone(pat, "run_comp_report", { address: A, property_type: "Industrial" });
    assert.ok(!again.result.isError, "the same report, already held, still answers");
    const held = await call(pat, "get_report", { ref });
    assert.ok(!held.result.isError);
  });

  await t.test("a trial is held to the site's daily cap, as on the page", async (t) => {
    const first = await callUntilDone(trial, "run_comp_report", { address: C, property_type: "Industrial" });
    assert.ok(!first.result.isError, first.text);
    assert.equal(searches(), 2);
    const second = await callUntilDone(trial, "run_comp_report", { address: "77 Delta Ave, Boise, ID 83702", property_type: "Industrial" });
    assert.equal(second.result.isError, true);
    assert.match(second.sc.error, /This site has reached its daily search limit/);
    assert.equal(searches(), 2);
  });

  await t.test("bulk_value keeps BULK_DAILY_ADDRESSES and starts nothing past it", async (t) => {
    const r = await call(pat, "bulk_value", {
      addresses: ["1 Alpha St, Boise, ID 83702", "2 Beta St, Boise, ID 83702"], property_type: "Industrial",
    });
    assert.equal(r.result.isError, true);
    assert.equal(r.sc.left_today, 1);
    assert.equal(tables.bulk_jobs.filter((j) => j.user_id === PAT.id).length, 0);
  });

  await t.test("a street with no city is refused before anything is searched", async (t) => {
    const before = searches();
    const r = await call(pat, "run_comp_report", { address: "1200 W Industrial Blvd", property_type: "Industrial" });
    assert.equal(r.result.isError, true);
    assert.match(r.sc.error, /city and state/);
    assert.equal(searches(), before);
  });
});

test("nothing a member passes to a tool reaches a console line", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("// The connector's tools (2026-12-03");
  const end = src.indexOf("const MCP_TOOL_HANDLERS");
  assert.ok(start > 0 && end > start, "the connector's section was found");
  const lines = src.slice(start, end).split("\n").filter((l) => /console\.\w+\(/.test(l));
  assert.ok(lines.length >= 3, "the scan read the console lines");
  for (const l of lines) {
    assert.ok(!/\b(args|a\.\w+|input\.\w+|loan|purchase|ltv|address)\b/.test(l), l.trim());
  }
});
