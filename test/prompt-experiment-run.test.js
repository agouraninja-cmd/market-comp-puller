// Prompt experiments (server.js PROMPT_EXPERIMENTS, 2026-12-01), wired into a
// real server.js against a stub search provider. The rules: an experiment's
// block reaches the prompt only for an internal caller (x-admin-key) who names
// it; anybody else's field is ignored; an experiment's report is never read
// from or written to the shared cache; and an unknown name is refused rather
// than run as the control prompt under a new label.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const shared = require("./helpers/boot");

const ADMIN = "test-admin-key-not-a-real-one";
const BLOCK = /COMPARABLE MEANS THE SAME PRODUCT, IN THE SAME PRICE TIER/;
const DAYS_AGO = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 7);

const ANSWER = {
  summary: "Industrial sales have been steady.",
  currency: "USD",
  subject_size_sqft: "30000",
  comps: [1, 2, 3, 4].map((i) => ({
    address: `${100 * i} Example Rd, Boise, ID`, date: DAYS_AGO(60), transaction: "Sale",
    size_sqft: "30,000", price_or_rate: `$${5 + i},000,000`, source_type: "listing",
    source_url: "https://www.loopnet.com/Listing/example",
  })),
  avg_price_per_sqft: "$200",
  market_cap_rate_range: { low: "6.0%", high: "6.75%" },
  value_drivers: ["Vacancy is tight."],
  market_trend: "Stable.",
  search_radius: "5 miles",
};

async function startStub() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let sent = {};
      try { sent = JSON.parse(body || "{}"); } catch (_) {}
      calls.push({ prompt: JSON.stringify(sent.messages || "") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 500 },
        content: [{ type: "text", text: JSON.stringify(ANSWER) }] }));
    });
  });
  await new Promise((r) => server.listen(0, r));
  return { url: `http://localhost:${server.address().port}/v1/messages`, calls,
           stop: () => new Promise((r) => server.close(r)) };
}

function search(base, body, admin) {
  return fetch(base + "/api/comps", {
    method: "POST",
    headers: { "content-type": "application/json", ...(admin ? { "x-admin-key": ADMIN } : {}) },
    body: JSON.stringify({ address: "1200 W Main St, Boise, ID", type: "Industrial", months: 24, ...body }),
  });
}

test("a prompt experiment reaches the prompt for the admin key only, and never the cache", async (t) => {
  const stub = await startStub();
  t.after(() => stub.stop());
  const srv = await shared.boot({
    ACCOUNT_WALL: "off", GUEST_SEARCH_LIMIT: "5", ADMIN_KEY: ADMIN,
    SEARCH_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key-not-a-real-one",
    STREAM_ANTHROPIC: "off", SEARCH_API_URL: stub.url, COMP_WIDER_SEARCH: "off",
  });
  t.after(() => srv.stop());

  await t.test("the admin key names it: the block is in the prompt", async () => {
    const res = await search(srv.base, { experiment: "comparability" }, true);
    assert.equal(res.status, 200, (await res.text()).slice(0, 300));
    assert.equal(stub.calls.length, 1);
    assert.match(stub.calls[0].prompt, BLOCK);
  });

  await t.test("asked again, it is searched again: the experiment wrote nothing to the cache", async () => {
    const res = await search(srv.base, { experiment: "comparability" }, true);
    assert.equal(res.status, 200);
    assert.equal(stub.calls.length, 2);
  });

  await t.test("a member naming it gets the ordinary prompt, and a search the experiment did not cache", async () => {
    const res = await search(srv.base, { experiment: "comparability" }, false);
    assert.equal(res.status, 200, (await res.text()).slice(0, 300));
    assert.equal(stub.calls.length, 3, "billed: nothing was cached under this address before");
    assert.doesNotMatch(stub.calls[2].prompt, BLOCK);
  });

  await t.test("the ordinary search still caches as before", async () => {
    const res = await search(srv.base, {}, false);
    assert.equal(res.status, 200);
    assert.equal(stub.calls.length, 3, "served from the cache the member's search wrote");
  });

  await t.test("an unknown name is refused, never run as the control", async () => {
    const res = await search(srv.base, { experiment: "no-such-thing", fresh: true }, true);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /Unknown prompt experiment/);
    assert.equal(stub.calls.length, 3);
  });
});
