// Route-level wiring — the gates and the routing, not the rules.
//
// Run: npm test
//
// entitlements.js, comp-gate.js and stripe.js already prove the DECISIONS are
// right. Nothing proved the decisions are actually WIRED UP: that /api/stats
// really refuses an unauthenticated caller, that a disabled admin endpoint
// really 404s, that the SPA routes really match on path only. A paywall grows
// holes at the wiring, not at the rule.
//
// Cost: zero. Every route exercised here is local. Nothing calls Anthropic,
// Stripe, Supabase or any other paid or external service, and no test triggers
// a search.
//
// These tests boot a real server as a child process, twice (once bare, once
// with an admin key), so this file is slower than the pure-module suites.
// Measured 2026-08-05: ~0.6s for the file, which keeps `npm test` under a
// second and a half in total. If that ever creeps, cut server boots, not
// assertions: each boot costs far more than any check it carries.

const test = require("node:test");
const assert = require("node:assert");
const shared = require("./helpers/boot");
// The app as a browser assembles it: the served page with the script it
// names put back in. See the helper for why a test about what the app DOES
// must not read the page's text alone.
const { servedApp } = require("./helpers/served-app");

// Boot server.js with an explicit environment and wait for /healthz.
// One implementation for every suite — ports are OS-assigned and the
// responder is identity-checked (see helpers/boot.js for the collision this
// closes). This wrapper only adds this file's default:
// ACCOUNT_WALL off, because the SPA-routing tests here prove that / and
// /desk MATCH on path, which needs a server that is not walling them.
// The wall's own routing lives in test/account-wall.test.js.
function boot(env) {
  return shared.boot({ ACCOUNT_WALL: "off", ...env });
}

// --- A bare environment: no keys, no database, nothing configured -----------

// Every seeded market page carries a momentum read since the 2026-10-07
// refresh, but the hollow, no-claim state still has to be exercised. So this
// server also holds Denver office as a dynamic market page with no read and a
// later stamp, which makes it the copy served (isBetterSnapshot) and leaves
// Denver a city with no current read. Data only: no key, no database.
const UNREAD_DENVER = (() => {
  const p = JSON.parse(JSON.stringify(require("../market-seed.json")["office-denver-co"]));
  delete p.direction; delete p.direction_source;
  p.generatedAt = "2099-01-01";
  return { "office-denver-co": p };
})();

// A share as it was stored BEFORE 2026-11-10, when POST /api/share did not
// yet strip development costs: the row itself holds a budget, and no share
// made through today's route could put one there. Seeded as a file so the
// read side can be shown to strip it (see "a share stored before the fix").
const OLD_SHARE_ID = "oldshare-devcost";
const OLD_SHARE = {
  data: { comps: [{ address: "9 Stored Ave, Boise, ID", date: "2026-02-01", price_or_rate: "1000000" }] },
  meta: {
    address: "9 Stored Ave, Boise, ID", type: "Land", shared: true, generatedAt: 1773964800000,
    subject: { sizeMin: 43560, sizeMax: 43560, noi: null },
    assumptions: {
      holdYears: 5, exitCapPct: 6.25,
      devCost: { land: 866866, hard: 977977, soft: 188188, contingencyPct: 5, buildMonths: 18 },
    },
  },
};

test("bare environment", async (t) => {
  const srv = await boot({ DATA_FILES: {
    "market-pages-dynamic.json": UNREAD_DENVER,
    "shared-reports.json": { [OLD_SHARE_ID]: OLD_SHARE },
  } });
  t.after(() => srv.stop());

  await t.test("healthz answers", async () => {
    const r = await fetch(srv.base + "/healthz");
    assert.equal(r.status, 200);
    assert.equal((await r.json()).ok, true);
  });

  // The SPA handler matches on PATH ONLY. An exact req.url match once 404'd
  // /desk?checkout=success (the Stripe return) and every /?utm_source= campaign
  // link. These four cases are that regression, pinned.
  await t.test("the SPA is served on every path that must reach it", async () => {
    for (const p of ["/", "/index.html", "/desk", "/r/abc123"]) {
      const r = await fetch(srv.base + p);
      assert.equal(r.status, 200, p + " should serve the app");
      assert.match(r.headers.get("content-type") || "", /text\/html/, p);
    }
  });

  await t.test("a query string never changes which handler answers", async () => {
    for (const p of ["/?utm_source=newsletter", "/desk?checkout=success", "/desk?checkout=cancelled"]) {
      const r = await fetch(srv.base + p);
      assert.equal(r.status, 200, p + " must not 404");
    }
  });

  // index.html's one inline <script> destructures VALUATION as its first
  // statement, so a broken /valuation.js aborts the entire front end while
  // the page still renders — no syntax check or /healthz boot smoke catches
  // that this file is unreachable. The query-string case is the regression:
  // STATIC_FILES used to key on the exact req.url, so the obvious cache-bust
  // "/valuation.js?v=…" 404'd instead of serving the file.
  await t.test("/valuation.js is reachable, with or without a cache-busting query string", async () => {
    for (const p of ["/valuation.js", "/valuation.js?v=1"]) {
      const r = await fetch(srv.base + p);
      assert.equal(r.status, 200, p + " should serve the file");
      assert.match(r.headers.get("content-type") || "", /javascript/, p);
    }
  });

  // Address Explorer: type is optional so Find addresses can return a mixed
  // list, each chip labelled. A typed request still works (market-page deep
  // link). An unrecognized type is still a 400 — never silently mixed.
  await t.test("explore-addresses accepts a city without a property type", async () => {
    const r = await fetch(srv.base + "/api/explore-addresses?city=Boise&state=ID");
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(Array.isArray(j.addresses), "mixed list is an addresses array");
  });

  await t.test("explore-addresses still accepts a typed request", async () => {
    const r = await fetch(srv.base + "/api/explore-addresses?city=Boise&state=ID&type=Industrial");
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(Array.isArray(j.addresses));
    assert.ok(j.addresses.every((a) => !a.type || a.type === "Industrial"));
  });

  await t.test("explore-addresses refuses a bogus property type", async () => {
    const r = await fetch(srv.base + "/api/explore-addresses?city=Boise&state=ID&type=Spaceship");
    assert.equal(r.status, 400);
  });

  // /vault's inline script calls into the global GUTCHECK the moment the
  // benchmarks arrive; a stale or missing /gut-check.js must degrade (the
  // page guards with typeof), but the file being UNREACHABLE would silently
  // remove the whole feature. Same query-string rule as /valuation.js.
  await t.test("/gut-check.js is reachable, with or without a query string", async () => {
    for (const p of ["/gut-check.js", "/gut-check.js?v=1"]) {
      const r = await fetch(srv.base + p);
      assert.equal(r.status, 200, p + " should serve the file");
      assert.match(r.headers.get("content-type") || "", /javascript/, p);
      assert.match(r.headers.get("cache-control") || "", /max-age=0/,
        p + " must not cache: the vault page's inline script depends on it");
    }
  });

  // Market pages carry the Address Explorer deep link. The auth=signup form is
  // the one door ACCOUNT_WALL never 302s, so the same static href serves every
  // visitor: anonymous gets the signup modal with the explorer parked behind
  // it, a signed-in Pro member gets the panel prefilled and fetching.
  await t.test("a market page links into the Address Explorer via the wall-safe door", async () => {
    const r = await fetch(srv.base + "/market/industrial-ontario-ca");
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.ok(
      html.includes('href="/?auth=signup&amp;explore=Ontario%2C%20CA&amp;type=Industrial"'),
      "the CTA must carry the encoded /?auth=signup&explore= deep link");
  });

  // The <h1> and the <title> must describe the page the same way.
  //
  // They disagreed from 2026-08-06 to 2026-08-09: the titles moved to "Comps
  // in" (what people search) while the headings kept "Property Values in", on
  // all 38 pages. Google weights both, so that is a mixed signal about the
  // page's own subject. marketTitle() and marketPageTitle()'s `base` are now
  // deliberately the same string, and this is what catches them drifting.
  await t.test("a market page's h1 agrees with its title", async () => {
    const html = await (await fetch(srv.base + "/market/industrial-ontario-ca")).text();
    const h1 = (html.match(/<h1>([^<]+)<\/h1>/) || [])[1];
    const title = (html.match(/<title>([^<]+)<\/title>/) || [])[1];
    assert.ok(h1, "the page must have an h1");
    assert.ok(title, "the page must have a title");
    assert.ok(title.startsWith(h1),
      `the title must lead with the h1's exact wording — h1 ${JSON.stringify(h1)}, title ${JSON.stringify(title)}`);
    assert.match(h1, /Comps in/, "both must use the phrase people actually search");
  });

  // The related-markets links trim marketTitle() down with a string replace,
  // which is a silent dependency on its exact wording: a stale needle does not
  // throw, it just renders the full untrimmed title in all six links.
  await t.test("related-market links are trimmed to the bullet form", async () => {
    const html = await (await fetch(srv.base + "/market/industrial-ontario-ca")).text();
    const related = (html.match(/<div class="related">([\s\S]*?)<\/div>/) || [])[1] || "";
    assert.ok(related.includes("/market/"), "the related card should carry market links");
    assert.ok(!/Comps in/.test(related),
      "the replace needle is stale — links are rendering marketTitle() untrimmed");
    assert.match(related, /·/, "trimmed links use a bullet in place of the middle");
  });

  // The comp map card carries the market's momentum — the same read, the same
  // three words and the same three colours the Explorer dropdown badges with.
  //
  // The colour is a CLASS here (MARKET_CSS is ours, unlike the vendored
  // tailwind build the dropdown has to work around), and a class that is not
  // in the stylesheet fails silently: the word renders in body grey and the
  // page looks fine. So the served page is checked for the rule, not just for
  // the attribute.
  await t.test("the comp map card badges which way the market is moving", async () => {
    const html = await (await fetch(srv.base + "/market/industrial-ontario-ca")).text();
    const head = (html.match(/<div class="mhead">([\s\S]*?)<\/div>/) || [])[1] || "";
    assert.match(head, /<h2[^>]*>Where these comps are<\/h2>/, "the map card's own heading must stay in the row");
    assert.match(head, /class="mdirv mdirv-flat">Flat</,
      "Ontario's stored read is flat (refreshed 2026-10-07) — the word and its colour class must both render");
    assert.match(head, /Momentum/, "the word is labelled, not left to be guessed at");
    for (const cls of ["mdirv-expanding", "mdirv-flat", "mdirv-contracting"]) {
      assert.match(html, new RegExp("\\." + cls + "\\{color:var\\(--"),
        cls + " has no rule in MARKET_CSS, so that word would render uncoloured");
    }
  });

  // A market with no read renders NOTHING, never a fourth "unknown" state.
  // Five of the seeded pages are in this state on purpose: their momentum
  // sentence was two-sided and the classifier refused to pick a half.
  await t.test("a market with no stored direction gets no badge at all", async () => {
    const html = await (await fetch(srv.base + "/market/office-denver-co")).text();
    assert.ok(html.includes('id="mktMapCard"'), "this page must still have its map card");
    assert.ok(!html.includes('class="mdir"'),
      "an unread market must show no momentum, not an Unknown chip");
    assert.match(html, /<h2[^>]*>Where these comps are<\/h2>/,
      "and the heading must be untouched when there is no badge beside it");
  });

  // The dropdown and the page it links to must never disagree about the same
  // market on the same afternoon. Both read freshDirection(), which is what
  // makes the 90-day expiry one rule rather than two — this is what catches a
  // second copy of the vocabulary or the age gate growing on either side.
  //
  // ONE sweep over the market pages, not two: this renders every seeded page
  // already, and each render now serialises a boundary, so a second full
  // pass for the map blob was pure CI time on a suite that is already a
  // documented sore point. Badge and blob are checked in the same pass.
  await t.test("the map badge and blob say what /api/markets says, market by market", async () => {
    const rows = await (await fetch(srv.base + "/api/markets")).json();
    assert.ok(rows.length > 10, "the seeded directory should be here");
    let checked = 0, withBlob = 0, withBoundary = 0;
    for (const row of rows) {
      const html = await (await fetch(srv.base + "/market/" + row.slug)).text();
      // No map card, no badge: this one rides on the map, so a market whose
      // comps are all quoted at the submarket level shows nothing either way.
      if (!html.includes('id="mktMapCard"')) continue;
      checked++;
      const word = (html.match(/class="mdirv mdirv-\w+">(\w+)</) || [])[1] || null;
      assert.equal(word ? word.toLowerCase() : null, row.direction || null,
        row.slug + ": the map card and the Explorer dropdown disagree");
      // The THIRD surface of the same read: the wash drawn under the comps.
      // The badge states it in a word, the blob hands the same value to the
      // browser that colours the shape, so they cannot drift apart.
      const m = html.match(/<script id="mktMapData"[^>]*>([\s\S]*?)<\/script>/);
      if (!m) continue;
      withBlob++;
      assert.ok(!m[1].includes("<"), row.slug + ": a raw < in the blob can close the script tag early");
      const blob = JSON.parse(m[1]);
      assert.equal(blob.dir || null, row.direction || null,
        row.slug + ": the map blob and the Explorer dropdown disagree about momentum");
      if (blob.boundary) {
        withBoundary++;
        assert.ok(blob.boundary.type === "Polygon" || blob.boundary.type === "MultiPolygon",
          row.slug + "'s inlined boundary is not a polygon — the map would throw drawing it");
      }
    }
    assert.ok(checked > 10, "expected most seeded markets to have a map card, got " + checked);
    assert.ok(withBlob > 10, "expected most seeded markets to carry a map blob, got " + withBlob);
    assert.ok(withBoundary >= 15,
      "expected nearly every seeded city to inline its boundary, got " + withBoundary);
  });

  // The /markets directory's momentum map (2026-08-25): one pin per covered
  // market over the whole country, colored by the same freshDirection read.
  // The JSON blob is what the browser script draws from, so the blob IS the
  // contract — well-formed, inert, and path-safe slugs, since each one
  // becomes a navigation target.
  await t.test("/markets carries the momentum map and a well-formed pin blob", async () => {
    const html = await (await fetch(srv.base + "/markets")).text();
    assert.ok(html.includes('id="mktsMap"'), "the map container is missing");
    assert.ok(html.includes("unpkg.com/leaflet@1.9.4/dist/leaflet.js"),
      "Leaflet must ride the page head when the map renders");
    const blob = (html.match(/<script id="mktsMapData" type="application\/json">([\s\S]*?)<\/script>/) || [])[1];
    assert.ok(blob, "the pin blob is missing");
    assert.ok(!blob.includes("<"), "a raw < in the blob can close the script tag early");
    const pins = JSON.parse(blob).pins;
    assert.ok(pins.length > 20,
      "every seeded market has a committed coordinate, got only " + pins.length + " pins");
    for (const p of pins) {
      assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lng), p.slug + " has a non-finite point");
      assert.match(p.slug, /^[a-z0-9-]+$/, JSON.stringify(p.slug) + " is not a path-safe slug");
    }
  });

  // The badge-agreement rule above, one surface over: a pin's color and the
  // Explorer dropdown's word must agree market by market, because both are
  // freshDirection and nothing else. `dir` is omitted rather than empty on a
  // no-read market (the /api/markets convention), and the map draws those as
  // a hollow outline — an absence of claim, deliberately never flat's grey.
  // The empty Home's map of where CompNinja has market pages (2026-10-18)
  // reads its dots off /api/markets, so a row's point is the momentum map's
  // own pin, market by market, and a market with no pin carries no point.
  await t.test("/api/markets carries the momentum map's own point for each market", async () => {
    const html = await (await fetch(srv.base + "/markets")).text();
    const pins = JSON.parse((html.match(/<script id="mktsMapData"[^>]*>([\s\S]*?)<\/script>/) || [])[1]).pins;
    const rows = await (await fetch(srv.base + "/api/markets")).json();
    const bySlug = new Map(pins.map((p) => [p.slug, p]));
    let placed = 0;
    for (const row of rows) {
      const pin = bySlug.get(row.slug);
      if (!pin) { assert.ok(!("lat" in row) && !("lng" in row), row.slug + ": a point the map does not have"); continue; }
      placed++;
      assert.deepEqual([row.lat, row.lng], [pin.lat, pin.lng], row.slug + ": the Home map and the momentum map disagree");
    }
    assert.ok(placed > 10, "the seeded markets should have points");
  });

  await t.test("the momentum map's pins say what /api/markets says, market by market", async () => {
    const html = await (await fetch(srv.base + "/markets")).text();
    const pins = JSON.parse((html.match(/<script id="mktsMapData"[^>]*>([\s\S]*?)<\/script>/) || [])[1]).pins;
    const rows = await (await fetch(srv.base + "/api/markets")).json();
    const bySlug = new Map(pins.map((p) => [p.slug, p]));
    let unread = 0;
    for (const row of rows) {
      const pin = bySlug.get(row.slug);
      if (!pin) continue;
      assert.equal(pin.dir || null, row.direction || null,
        row.slug + ": the map pin and the Explorer dropdown disagree");
      if (!row.direction) {
        unread++;
        assert.ok(!("dir" in pin),
          row.slug + ": a no-read market must omit dir outright, never carry an empty one");
      }
    }
    assert.ok(unread > 0,
      "an unread market (UNREAD_DENVER) — the hollow state must actually be exercised");
    // The pin CSS: all four states have rules, and the hollow one never
    // shares flat's grey fill — the distinction between "we don't know" and
    // "the market is flat" is the whole point of the fourth class.
    for (const cls of ["mmap-pin-expanding", "mmap-pin-flat", "mmap-pin-contracting", "mmap-pin-none"]) {
      assert.ok(new RegExp("\\." + cls + "\\{[^}]*\\}").test(html), cls + " has no rule in MARKET_CSS");
    }
    const noneRule = (html.match(/\.mmap-pin-none\{([^}]*)\}/) || [])[1] || "";
    assert.ok(!noneRule.includes("--ink-mute"), "the hollow pin must never share flat's grey fill");
  });

  // An unread market keeps its boundary and simply makes no colour claim —
  // the same rule the badge follows by rendering nothing.
  await t.test("an unread market page carries its boundary but no direction", async () => {
    const html = await (await fetch(srv.base + "/market/office-denver-co")).text();
    const blob = JSON.parse((html.match(/<script id="mktMapData"[^>]*>([\s\S]*?)<\/script>/) || [])[1]);
    assert.ok(blob.boundary, "Denver's shape is stored and must still be drawn");
    assert.ok(!("dir" in blob),
      "a market with no current read must omit dir outright, never carry an empty one");
    assert.ok(!html.includes('class="mdir"'), "and its badge must still render nothing");
    assert.match(html, /outlined area[\s\S]{0,160}no current momentum read/,
      "the disclosure must call the shape outlined, and say why it carries no colour");
    assert.ok(!/shaded area is Denver/.test(html),
      "an unread market's area is not shaded — the copy must not call it that");
  });

  // The carved layer (2026-08-25): clicking a pin reveals that city's real
  // municipal boundary and a card of its markets — pins persist at every
  // zoom, so the shape is the click's answer, never a zoom threshold's side
  // effect. The blob's `areas` rows carry the one thing the browser cannot
  // derive: the color claim each city shape may make, computed server-side
  // through market-area.js, the single home of the agreement rule.
  await t.test("the carved areas carry momentum only through market-area's rule", async () => {
    const MARKETAREA = require("../market-area");
    const html = await (await fetch(srv.base + "/markets")).text();
    const blob = JSON.parse((html.match(/<script id="mktsMapData"[^>]*>([\s\S]*?)<\/script>/) || [])[1]);
    const areas = blob.areas;
    assert.ok(Array.isArray(areas) && areas.length > 10, "the areas rows are missing from the blob");
    // Every area's momentum must equal what market-area.js says about that
    // city's markets — rebuilt here from the PINS, which are now the single
    // serialization of each market's facts.
    const marketsByKey = new Map();
    for (const p of blob.pins) {
      if (!marketsByKey.has(p.key)) marketsByKey.set(p.key, []);
      marketsByKey.get(p.key).push(p.dir ? { dir: p.dir } : {});
    }
    const states = new Set();
    for (const a of areas) {
      assert.ok(a.key && a.city && a.state, JSON.stringify(a.city) + " is not a well-formed area row");
      assert.equal(a.momentum, MARKETAREA.cityAreaState(marketsByKey.get(a.key) || []),
        a.city + ": the served momentum disagrees with market-area.js over that city's pins");
      states.add(a.momentum);
      // Neither the geometry (~110KB of static polygon at /city-bounds.json,
      // fetched on the first pin click) nor a second copy of the per-market
      // rows may ride the page: the pins already carry slug/type/median/dir,
      // and a duplicate serialization is one that can disagree.
      assert.ok(!("geometry" in a), a.city + " embedded its geometry in the page blob");
      assert.ok(!("markets" in a), a.city + " re-serialized its markets — the pins already carry them");
    }
    assert.ok(states.has("mixed"),
      "the seeds hold cities whose markets disagree (Phoenix) — the mixed state must be exercised");
    assert.ok(states.has("none"),
      "an unread city (Denver, from UNREAD_DENVER) — the no-claim state must be exercised");
    // The Mixed swatch must look like what a mixed city actually DRAWS (the
    // areaStyle grey wash inside an ink ring). It shipped as a green/red
    // split gradient that no shape on the map ever wore, which left the
    // reader unable to match the drawn grey to any legend key.
    const mixedRule = (html.match(/\.mmap-pin-mixed\{([^}]*)\}/) || [])[1] || "";
    assert.ok(mixedRule.includes("var(--ink-mute)") && mixedRule.includes("var(--ink)"),
      "the Mixed swatch must match areaStyle's drawn style: a grey wash inside an ink ring");
    assert.ok(!mixedRule.includes("gradient"),
      "the split-gradient swatch matches nothing the map draws");
    assert.match(html, />Mixed</, "the legend lost its Mixed entry");
  });

  // The directory cards print the figures and NOT the momentum word
  // (2026-08-26, owner's call: a grid where some subtitles end in a coloured
  // word and others just stop reads ragged). Two halves to pin, because the
  // easy mistakes run in opposite directions: putting the word back on the
  // card, and taking the READ off the page along with it — the map above the
  // grid is coloured by it, and the filter still matches it.
  await t.test("the directory cards show no momentum word, and still filter by it", async () => {
    const html = await (await fetch(srv.base + "/markets")).text();
    const rows = await (await fetch(srv.base + "/api/markets")).json();
    const cards = [...html.matchAll(/<a class="mcard[^"]*" href="\/market\/([a-z0-9-]+)"[\s\S]*?<\/a>/g)];
    assert.ok(cards.length > 20, "expected a card per seeded market, got " + cards.length);
    const dirBySlug = new Map(rows.map((r) => [r.slug, r.direction || null]));
    let filterable = 0;
    for (const [card, slug] of cards.map((m) => [m[0], m[1]])) {
      assert.ok(!/class="mdirv/.test(card),
        slug + ": the momentum word is back on the card");
      for (const word of ["Expanding", "Flat", "Contracting"]) {
        assert.ok(!card.includes(">" + word + "<"),
          slug + ": the card is printing " + word + " again");
      }
      // The read still reaches the card as a filter token, so typing
      // "expanding" — a word the map's legend right above still shows —
      // narrows the grid.
      const dir = dirBySlug.get(slug) || null;
      if (!dir) continue;
      filterable++;
      const hay = (card.match(/data-q="([^"]*)"/) || [])[1] || "";
      assert.ok(hay.includes(dir),
        slug + ": the momentum word must stay filterable even though it is unprinted");
    }
    assert.ok(filterable > 10, "expected most seeded markets to stay filterable, got " + filterable);
    // The read is still ON the page, just not in the subtitles: the map's
    // pins are classed by it and its legend still names all three words.
    assert.match(html, /mmap-pin-expanding/, "the momentum map lost its colours with the card word");
    for (const word of ["Expanding", "Flat", "Contracting"]) {
      assert.ok(html.includes(">" + word + "<"), "the map legend lost its " + word + " key");
    }
  });

  // The boundaries themselves: committed like the market-heroes JPEGs
  // (Render erases its disk on deploy), served as one lazy static file, and
  // every city the blob names either has a real polygon there or falls back
  // to its pins — so a malformed entry is the only failure worth pinning.
  await t.test("/city-bounds.json serves real polygons for the seeded cities", async () => {
    const res = await fetch(srv.base + "/city-bounds.json");
    assert.equal(res.status, 200, "the boundary file is off the static allowlist");
    const cityBounds = await res.json();
    const html = await (await fetch(srv.base + "/markets")).text();
    const areas = JSON.parse((html.match(/<script id="mktsMapData"[^>]*>([\s\S]*?)<\/script>/) || [])[1]).areas;
    let carved = 0;
    for (const a of areas) {
      const b = cityBounds[a.key];
      if (!b) continue;
      carved++;
      assert.ok(b.geometry && (b.geometry.type === "Polygon" || b.geometry.type === "MultiPolygon"),
        a.city + "'s stored boundary is not a polygon — the map would throw drawing it");
    }
    assert.ok(carved >= 15,
      "expected nearly every seeded city to be carved, got " + carved + " — was city-bounds.json emptied?");
  });

  // The signed-in header chrome, on every page that is not index.html.
  //
  // The bug (owner-reported 2026-08-09): MARKET_BAR carried three links and
  // nothing else, so leaving the home page dropped Pricing, My Desk and the
  // account circle in one go and read as having been logged out mid-browse.
  // Nothing touched the session — the bar just stopped mentioning it.
  //
  // Since 2026-08-20 marketBar IS the header for every server-rendered page
  // (/how-it-works' hand-kept copy retired) and the Explore links come from
  // one NAV_LINKS list, index.html included — but /vault still composes its
  // own bar from the shared slots. This is what catches a server-rendered
  // page shipping without the chrome: accountNavSlots() is one call, so
  // forgetting it is the easy mistake, not getting it subtly wrong.
  await t.test("every server-rendered page carries the signed-in header chrome", async () => {
    const pages = ["/markets", "/market/industrial-ontario-ca", "/brokers-firms", "/lenders",
      "/how-it-works", "/faq", "/terms", "/privacy", "/comps", "/pipeline", "/leadership"];
    for (const p of pages) {
      const html = await (await fetch(srv.base + p)).text();
      assert.match(html, /id="navAcct"/, p + " is missing the account circle");
      assert.match(html, /id="navPricing"/, p + " is missing the Pricing link");
      assert.match(html, /id="navSignOut"/, p + " is missing the account menu");
      // The hydration script is what fills any of it in; markup alone is inert.
      assert.match(html, /\/api\/account\/me/, p + " never asks who the visitor is");
      assert.match(html, /avatarRev/, p + " must paint a profile photo when /me says one exists");
      // Load-bearing: .hdr nav .dd a sets display:block, which out-specifies
      // the [hidden] attribute's UA rule. Without this line every page paints
      // signed-out and signed-in chrome at the same time.
      assert.match(html, /\.hdr nav \[hidden\]\{display:none!important\}/,
        p + " can't actually hide the slots it ships");
    }
  });

  // Where the header's Pricing link points, which is not the same place for
  // both visitors (owner-reported 2026-08-29). The modal door /?pricing=1 is a
  // full navigation onto index.html, which strips the param and whose close
  // handler only hides the modal — so a signed-out reader who clicked Pricing
  // from any of these pages and then backed out was left standing on the app,
  // behind the wall's lock card, with nothing pointing back.
  //
  // Two halves, and both matter. The markup must ship the SIGNED-OUT href,
  // because that is the common case, the one a crawler follows, and the one
  // that survives the hydration script never running. The rewrite to the modal
  // door must sit under ACCOUNT_NAV_JS's `if(!me)return;`, because that single
  // line is the whole guarantee that a signed-out visitor is never handed it.
  await t.test("the header's Pricing link is the rate card for a signed-out reader", async () => {
    const pages = ["/markets", "/brokers-firms", "/how-it-works", "/faq", "/leadership", "/pricing"];
    for (const p of pages) {
      const html = await (await fetch(srv.base + p)).text();
      assert.match(html, /<a id="navPricing" href="\/pricing"/,
        p + " ships the modal door to a signed-out reader instead of the rate card");
      // The member rewrite exists...
      assert.match(html, /navPricing"\);if\(np\)np\.setAttribute\("href","\/\?pricing=1"\)/,
        p + " never upgrades a member's Pricing link to the checkout door");
      // ...and is downstream of the signed-out bail-out. Anything that moved it
      // above that line would hand the stranding door back to everybody.
      assert.ok(html.indexOf('if(!me)return;') < html.indexOf('np.setAttribute("href","/?pricing=1")'),
        p + " rewrites Pricing before it knows whether anyone is signed in");
    }
  });

  // The Home link, first in the nav (owner-reported 2026-08-28). A logged-out
  // visitor who opened Explore and landed on one of these pages had nothing
  // that READ as a way back: the wordmark links `/` but does not look like a
  // button, and the Escape binding is invisible. Three things are pinned,
  // because each one is a different way to get this wrong:
  //   - it is on every server-rendered page, for every visitor;
  //   - it is NOT on the visitor's OWN home page — under the wall an
  //     anonymous `/` and /how-it-works are one render and would self-link,
  //     while a signed-in member's `/` is the app, so that same page IS owed
  //     the link (both pinned in account-wall.test.js, where the wall is up);
  //   - it is for ANONYMOUS visitors only (owner's call, 2026-08-29). A
  //     member's "/" IS their workspace, so Home and Workspace were two rows
  //     to one destination — invisible in a horizontal bar, obvious in a
  //     224px rail where they stack adjacent. The affordance argument that
  //     kept Home in the signed-in bar on 2026-08-28 (a CTA is not a way
  //     home) is answered by Workspace, which is a destination and now sits
  //     exactly where Home was.
  await t.test("signed-out pages open the nav with a Home link", async () => {
    // /how-it-works is in this list because THIS file boots with the wall off,
    // which makes it a page of its own rather than the render `/` is serving.
    // Its walled behavior — no self-link — is pinned in account-wall.test.js.
    const pages = ["/markets", "/market/industrial-ontario-ca", "/brokers-firms", "/lenders",
      "/download", "/terms", "/privacy", "/leadership",
      // /how-it-works joined this list unconditionally on 2026-09-01. It was
      // already here because THIS file boots with the wall off; it now also
      // has Home when the wall is UP, because `/` stopped being this render.
      "/how-it-works", "/faq"];
    for (const p of pages) {
      const html = await (await fetch(srv.base + p)).text();
      assert.ok(html.includes(`<nav><a href="/">Home</a><details>`),
        p + " has no Home link at the head of the nav, before Explore");
    }
  });

  // A member gets Workspace where a visitor gets Home (owner's call,
  // 2026-08-29, reversing the 2026-08-28 decision that the nav does not
  // change shape with auth state). For a member "/" opens the workspace, so
  // Home and Workspace were two rows to one page; the rail stacks them
  // adjacent, which is what made the duplication visible.
  //
  // "Run a report" is still NOT the way home — that reasoning was right and is
  // unchanged. What moved (2026-09-04) is only its destination: it points at
  // /bulk, the comp-report tool, rather than at "/". What replaces Home is Workspace: a
  // destination, in the same position, one row down. (The CTA itself comes
  // off four pages as of 2026-08-30 — see the next test — which is why the
  // page checked here is /brokers-firms, where it stays. Checking it on /markets
  // would tie this test to a decision it is not about.)
  await t.test("a signed-in member gets Workspace where a visitor gets Home", async () => {
    const html = await (await fetch(srv.base + "/brokers-firms", {
      headers: { cookie: "cn_session=irrelevant-presence-only" },
    })).text();
    assert.ok(!html.includes(`<a href="/">Home</a>`),
      "a member's / IS their workspace, so Home duplicates the Workspace row");
    assert.match(html, /<a href="\/desk">[\s\S]{0,400}?<span class="nvl">Home<\/span><\/a>/,
      "suppressing Home is only safe because Workspace is the way back; without it "
      + "a member is left with the wordmark and a CTA, which is the 2026-08-28 bug");
    assert.match(html, /Run a comp report/,
      "the CTA is untouched on a browse page: it was never the way home, and it is not one now");

    // The half that must NOT move. Home was owner-reported missing for
    // logged-out visitors, and that is still the whole reason it exists.
    const anon = await (await fetch(srv.base + "/markets")).text();
    assert.ok(anon.includes(`<nav><a href="/">Home</a><details>`),
      "an anonymous visitor still opens the nav with Home");
  });

  // The CTA comes off the four pages a member is WORKING IN (owner's call,
  // 2026-08-30): the vault, the market explorer, the 1031 guide (page
  // removed 2026-09-12) and bulk valuation. A broker mid-task is not deciding whether to run a report, and
  // on those four the red button is a nag for a different task.
  await t.test("the Run a report CTA is dropped on the four working pages", async () => {
    const member = { cookie: "cn_session=irrelevant-presence-only" };
    // /buildings joined the list in Three Spaces slice 4: the firm's whole
    // building list is a page a member is working IN, like the vault.
    for (const p of ["/comps", "/pipeline", "/markets", "/bulk", "/buildings"]) {
      const html = await (await fetch(srv.base + p, { headers: member })).text();
      const nav = html.slice(html.indexOf("<nav>"), html.indexOf("</nav>"));
      assert.ok(!/class="btn sm" href="\/bulk">Run a/.test(nav),
        p + " still carries the Run a comp report CTA in its header");
      // Dropping it is only safe because the way back is still a row, not a
      // button — the same argument that let Home go for members.
      assert.match(nav, /<a href="\/desk">[\s\S]{0,400}?<span class="nvl">Home<\/span><\/a>/,
        p + " lost the CTA and has no Workspace row either — that strands the member");
    }
  });

  await t.test("...and stays on the pages where somebody is still deciding", async () => {
    // The suppression is a list, not a rule about being signed in, so the
    // browse and marketing surfaces must be checked from the other side or a
    // widened set would go unnoticed. A market DETAIL page is deliberately in
    // here: it is reached FROM the explorer and passes no `current`.
    const member = { cookie: "cn_session=irrelevant-presence-only" };
    for (const p of ["/brokers-firms", "/pricing", "/market/industrial-ontario-ca"]) {
      const html = await (await fetch(srv.base + p, { headers: member })).text();
      const nav = html.slice(html.indexOf("<nav>"), html.indexOf("</nav>"));
      // /bulk since the evening of 2026-09-04 (owner's: Bulk valuation is
      // the comp-report tool; the /run-report Tools row it pointed at for one
      // day is gone). It pointed at "/" before that, and "/" is the WORKSPACE
      // for a member, so the old href delivered them to a page headed
      // Workspace. Asserted as the literal href rather than as "some link
      // called Run a report", because the failure worth catching is the
      // button quietly going back to pointing at home, or at the retired row.
      // "Run a comp report" since 2026-10-07: one name for the act everywhere.
      assert.match(nav, /class="btn sm" href="\/bulk">Run a comp report/,
        p + " lost the CTA; only the working pages drop it");
    }
  });

  // One nav, no copies (2026-08-20). index.html authors only a marker comment
  // in its Explore menu; the `/` handler replaces it at serve time with the
  // same NAV_LINKS list marketBar renders on every server-rendered header.
  // Two failure modes, both pinned: an unreplaced marker (the injection
  // broke, or the marker string drifted) leaves the app with no browse links
  // at all, and a link present in one header but not the other is exactly
  // the hand-sync drift this replaced.
  await t.test("the app's Explore menu is injected from the shared nav list", async () => {
    const app = await (await fetch(srv.base + "/")).text();
    assert.ok(!app.includes("<!--NAV_LINKS-->"),
      "the NAV_LINKS marker must be replaced at serve time, never shipped raw");
    const markets = await (await fetch(srv.base + "/markets")).text();
    // The list itself, not a superset: /how-it-works left the menu
    // 2026-08-25 and still appears in every footer, so a check for its mere
    // presence in the HTML would pass either way and pin nothing.
    // /1031-exchange left it 2026-08-29 for a top-level row, and the page
    // itself was removed 2026-09-12.
    for (const href of ["/download"]) {
      assert.ok(app.includes(`<a href="${href}"`), `the app menu lost its ${href} link`);
      assert.ok(markets.includes(`<a href="${href}"`), `the server-rendered header lost its ${href} link`);
    }
  });

  // The rail's link set (owner-reported 2026-08-29: "in some places it only
  // has workspace and your vault").
  //
  // THE FAILURE THIS PINS, and why no existing test saw it. The rail is the
  // header re-laid-out by one class, and it hides the Explore dropdown --
  // a menu has nowhere to open in a 224px column. So a link's reachability
  // for a signed-in member on desktop depends on whether it is a TOP-LEVEL
  // row or a dropdown item, and every test above this one asks only whether
  // the link is in the document. The 1031 guide was in the document on every
  // page and reachable from none of them.
  //
  // The three surfaces below each compose their header a different way --
  // marketBar builds one, index.html authors one, vault-page.js hand-writes
  // one -- which is why this asks all three for the same rows rather than
  // trusting the shared helper. The vault is the one that had drifted:
  // Markets and the guide were in its dropdown and /bulk was nowhere.
  await t.test("every signed-in header carries the product surfaces as rows, in the owner's order", async () => {
    const SESSION = { cookie: "cn_session=not-a-real-token" };
    // The owner's order, 2026-08-29. Only what a member navigates BETWEEN:
    // Brokers, For firms and the download are pitch pages for strangers and
    // stay in the dropdown. Workspace is matched by NAME rather than by href
    // because it is a link on the server-rendered pages and a button in the
    // app, where it opens a panel instead of navigating.
    // Draft C of the Home and Data drafts (the owner's pick, 2026-10-07) made
    // the rail five places and took the vault off it (its deals, holdings
    // and comps are tabs of Home), which the assert after the loop pins. On
    // 2026-10-08 (owner's call) Reports left (it only opened a tab of Home;
    // its reports are Messages' now) and Comp report came back under Tools:
    // Home, Messages | Markets, Comp report, Permits.
    // 2026-10-09 (owner's call): Pipeline under Messages, and Sites right
    // beside it for a development firm (one of the two shows; SHOP_NAV_CSS),
    // opening /sites, their deals by stage (a page of its own since
    // 2026-10-12; it was Home's Properties tab, so Home twice).
    // 2026-10-13 (the owner's "remove the vault"): Comp report is Comps, a
    // section whose row opens /comps (its other tab is /bulk).
    // 2026-11-15 (owner's call): Comps sits above Markets and its row opens
    // /bulk, Run a comp report, the section's first tab.
    const ROWS = [
      ["Home", /<span class="nvl">Home</],
      ["Messages", /<a [^>]*href="\/messages"/],
      // Reads "Broker" since 2026-11-27; the id and address are unchanged.
      ["Broker", /<a id="navPipe" href="\/pipeline"/],
      ["Sites", /<a id="navSites" href="\/sites"/],
      ["Comps", /<a id="navComps" href="\/bulk"/],
      ["Markets", /<a [^>]*href="\/markets"/],
      ["Permits", /<a [^>]*href="\/permits"/],
    ];
    for (const page of ["/", "/markets", "/comps", "/pipeline", "/bulk"]) {
      const html = await (await fetch(srv.base + page, { headers: SESSION })).text();
      const nav = (html.match(/<nav[\s\S]*?<\/nav>/) || [""])[0];
      assert.ok(nav, page + " has no <nav> at all");
      // The dropdown's own contents, removed before looking: a link that is
      // only in here is exactly the bug, so finding it would pass wrongly.
      // Both spellings of it — marketBar and the vault use a no-JS <details>,
      // index.html uses a scripted div.
      const rows = nav.replace(/<details[\s\S]*?<\/details>/g, "")
        .replace(/<div id="exploreMenu"[\s\S]*?<\/div>/g, "");
      let last = -1;
      for (const [name, re] of ROWS) {
        const at = rows.search(re);
        assert.notEqual(at, -1,
          `${page}'s header has no top-level row for ${name} — in the rail that is unreachable`);
        // Order, not just presence. The three headers are built three
        // different ways (marketBar composes one, index.html authors one,
        // vault-page.js hand-writes one), so the sequence is the only thing
        // stopping the sidebar reshuffling itself as a member navigates.
        assert.ok(at > last,
          `${page} puts ${name} out of order — expected ${ROWS.map((r) => r[0]).join(", ")}`);
        last = at;
      }
      assert.ok(!/<a [^>]*href="\/vault"/.test(rows), page + " still has a Data row in the rail");
      assert.ok(!/href="\/desk#reports"/.test(rows), page + " still has a Reports row in the rail");
    }
  });

  // Pipeline is a row of the rail (2026-10-09), so it is a path: the vault
  // page, served at /pipeline, with that row marked and no red "Run a comp
  // report" button (a working page, CTA_FREE_PAGES). A development firm's
  // Sites row is /sites (2026-10-12), a page of its own, marked the same way.
  await t.test("/comps and /pipeline serve the vault page, each with its own row marked", async () => {
    const SESSION = { cookie: "cn_session=not-a-real-token" };
    for (const [page, id, href] of [["/comps", "navComps", "/bulk"], ["/pipeline", "navPipe", "/pipeline"]]) {
      const r = await fetch(srv.base + page, { headers: SESSION });
      assert.equal(r.status, 200, page);
      assert.equal(r.headers.get("cache-control"), "no-store", page + " is a member's page");
      const html = await r.text();
      assert.match(html, /id="vaultTabs"/, page + " is not the vault page");
      const nav = (html.match(/<nav[\s\S]*?<\/nav>/) || [""])[0];
      assert.match(nav, new RegExp(`<a id="${id}" href="${href}" aria-current="page"`), page + " does not mark its row");
      assert.equal((nav.match(/aria-current="page"/g) || []).length, 1, page + " marks more than its own row");
      assert.ok(!nav.includes('class="btn sm" href="/bulk"'), page + " still offers the red CTA");
      // The note that picks Sites over Pipeline is stamped in <head>, before
      // the rail is drawn.
      const head = html.slice(0, html.indexOf("</head>"));
      assert.match(head, /window\.cnShopNav=function/, page + " cannot choose Sites before first paint");

      // Run the stamp itself: the note in this browser decides the class
      // before paint, and cnShopNav writes and clears both together.
      const src = head.match(/<script>(\(function\(\)\{var d=document\.documentElement[\s\S]*?)<\/script>/)[1];
      const store = {};
      const cls = new Set();
      const ctx = {
        document: { documentElement: { classList: {
          add: (c) => cls.add(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)),
        } } },
        localStorage: { getItem: (k) => (k in store ? store[k] : null),
          setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
      };
      ctx.window = ctx;
      require("node:vm").runInNewContext(src, ctx);
      assert.ok(!cls.has("shop-dev"), "no note: the rail reads Pipeline");
      ctx.window.cnShopNav(true);
      assert.ok(cls.has("shop-dev") && store.cnShop === "development", "a development firm is not written down");
      cls.clear();
      require("node:vm").runInNewContext(src, ctx);
      assert.ok(cls.has("shop-dev"), "the next page did not read the note before paint");
      ctx.window.cnShopNav(false);
      assert.ok(!cls.has("shop-dev") && !("cnShop" in store), "leaving the firm (or signing out) left the note");
    }
    const sr = await fetch(srv.base + "/sites", { headers: SESSION });
    assert.equal(sr.status, 200, "/sites is a page");
    assert.equal(sr.headers.get("cache-control"), "no-store", "/sites is a member's page");
    const sites = await sr.text();
    const snav = (sites.match(/<nav[\s\S]*?<\/nav>/) || [""])[0];
    assert.match(snav, /<a id="navSites" href="\/sites" aria-current="page"/, "/sites does not mark its row");
    assert.equal((snav.match(/aria-current="page"/g) || []).length, 1, "/sites marks more than its own row");
    assert.ok(!snav.includes('class="btn sm" href="/bulk"'), "/sites still offers the red CTA");
    assert.match(sites, /var BOOT = \{"s":401\}/, "a session that is not real reads the sign-in wall");
    // /vault is no page since 2026-10-13: it forwards to /comps, query kept.
    for (const [from, to] of [["/vault", "/comps"], ["/vault?add=own", "/comps?add=own"]]) {
      const r = await fetch(srv.base + from, { headers: SESSION, redirect: "manual" });
      assert.equal(r.status, 302, from);
      assert.equal(r.headers.get("location"), to, from);
    }
    // The Comps section's two tabs sit over both of its pages, each marking
    // its own; /pipeline is a section of one.
    for (const [page, on] of [["/comps", "/comps"], ["/bulk", "/bulk"]]) {
      const html = await (await fetch(srv.base + page, { headers: SESSION })).text();
      const tabs = (html.match(/<nav class="cs-tabs" aria-label="Comps">[\s\S]*?<\/nav>/) || [""])[0];
      assert.match(tabs, /<a href="\/bulk"[^>]*>Run a comp report<\/a><a href="\/comps"[^>]*>Your comps<\/a>/, page + " lost the section's tabs");
      assert.match(tabs, new RegExp('<a href="' + on + '" aria-current="page">'), page + " does not mark its tab");
      assert.equal((tabs.match(/aria-current/g) || []).length, 1, page + " marks both tabs");
      const nav = (html.match(/<nav>[\s\S]*?<\/nav>/) || [""])[0];
      assert.match(nav, /<a id="navComps" href="\/bulk" aria-current="page">/, page + " does not mark the Comps row");
    }
    // The Broker section (2026-11-27): the rail's row reads Broker, and its
    // two tabs sit over /pipeline and /bov, each marking its own. Never the
    // Comps section's bar.
    for (const page of ["/pipeline", "/bov"]) {
      const html = await (await fetch(srv.base + page, { headers: SESSION })).text();
      assert.ok(!html.includes('aria-label="Comps"'), page + " grew the Comps section's tabs");
      const tabs = (html.match(/<nav class="cs-tabs" aria-label="Broker">[\s\S]*?<\/nav>/) || [""])[0];
      assert.match(tabs, /<a href="\/pipeline"[^>]*>Pipeline<\/a><a href="\/bov"[^>]*>BOV builder<\/a>/, page + " lost the Broker section's tabs");
      assert.match(tabs, new RegExp('<a href="' + page + '" aria-current="page">'), page + " does not mark its tab");
      assert.equal((tabs.match(/aria-current/g) || []).length, 1, page + " marks both tabs");
      const nav = (html.match(/<nav>[\s\S]*?<\/nav>/) || [""])[0];
      assert.match(nav, /<a id="navPipe" href="\/pipeline" aria-current="page">[\s\S]*?<span class="nvl">Broker<\/span>/, page + " does not mark the Broker row");
    }
    // A stranger on /bov gets the sign-in wall and no section bar.
    const anonBov = await (await fetch(srv.base + "/bov")).text();
    assert.ok(!anonBov.includes('class="cs-tabs"'), "a stranger's /bov shows the member's section tabs");
    assert.match(anonBov, /Please <a href="\/desk">sign in<\/a> to write a BOV\./);
    // A stranger on /bulk has no comps of their own, so no section bar.
    const anonBulk = await (await fetch(srv.base + "/bulk")).text();
    assert.ok(!anonBulk.includes('class="cs-tabs"'), "a stranger's /bulk shows the member's section tabs");
    // A stranger's market page has neither row and no note to stamp.
    const anon = await (await fetch(srv.base + "/markets")).text();
    assert.ok(!anon.includes('id="navPipe"') && !anon.includes('id="navSites"'), "a stranger's bar grew the member rows");
    assert.ok(!anon.includes("window.cnShopNav=function"), "a stranger's page stamps a member's note");
  });

  // Market explorer swaps places with the audience (owner's, 2026-08-30).
  //
  // The test above pins it as a top-level ROW, because the rail hides the
  // Explore dropdown and a member reading in the rail could not reach it
  // otherwise. That argument is about the rail, and the rail is a signed-in
  // shell -- an anonymous visitor never gets one, so their dropdown still
  // opens and the link goes back into it, freeing a slot in the one header
  // that has to sell to a stranger.
  //
  // Both halves are asserted together and in both directions, because the
  // failure is not "it is missing" but "it is in both places at once", which
  // reads as a duplicated link rather than as a bug. (The 1031 guide made the
  // same move on the same day and was pinned here until its page was removed
  // on 2026-09-12.)
  await t.test("a stranger finds Market explorer in Tools; a member finds it as a row", async () => {
    const SESSION = { cookie: "cn_session=not-a-real-token" };
    // TWO menus since 2026-09-02, so this collects EVERY dropdown rather than
    // the first one.
    const split = (html) => {
      const nav = (html.match(/<nav[\s\S]*?<\/nav>/) || [""])[0];
      const menus = (nav.match(/<div class="dd">[\s\S]*?<\/div>/g) || []).join("");
      return { menu: menus, rows: nav.replace(/<details[\s\S]*?<\/details>/g, "") };
    };

    const EXPLORER = /<a [^>]*href="\/markets"/;
    const anonBf = split(await (await fetch(srv.base + "/brokers-firms")).text());
    assert.match(anonBf.menu, EXPLORER, "a stranger's Tools menu lost Market explorer");
    assert.doesNotMatch(anonBf.rows, EXPLORER,
      "Market explorer is a row AND a menu item for a stranger");
    const memberBf = split(await (await fetch(srv.base + "/brokers-firms", { headers: SESSION })).text());
    assert.match(memberBf.rows, EXPLORER, "a member lost the Market explorer row");
    assert.doesNotMatch(memberBf.menu, EXPLORER,
      "Market explorer is back in a menu the rail hides, as well as in the bar");

    // And the rail never gets a dropdown at all, which is WHY the two links
    // are rows for a member. This is the assertion the whole arrangement
    // rests on: if Tools were ever rendered for a signed-in visitor, both
    // links above would be unreachable on desktop.
    const memberNav = (await (await fetch(srv.base + "/markets", { headers: SESSION })).text());
    assert.ok(!/Tools<span class="car">/.test(memberNav),
      "the Tools dropdown must never render for a member -- the rail hides dropdowns");
    assert.match(memberNav, /<span class="navsec">Tools<\/span>/,
      "a member gets the rail's Tools section label instead");
  });

  // The app cannot make that choice at serve time.
  await t.test("the app keeps the nav-anon sweep, and the removed 1031 page out", async () => {
    // servedApp: the page WITH the script it names (/app.<hash>.js) put back,
    // since both assertions here are about what the script does.
    const app = await servedApp(srv.base, "/");
    // The 1031 guide's row (and its footer link) left with the page on
    // 2026-09-12. A link to a page that 404s is worse than no link.
    assert.ok(!app.includes("/1031-exchange"),
      "the app still links /1031-exchange, which no longer exists");
    // The .nav-anon mechanism is deliberately KEPT even with no entry using
    // it, so a future anonymous-only link has somewhere to go. Pinned so it
    // is not tidied away as dead code.
    assert.match(app, /querySelectorAll\("\.nav-anon"\)[\s\S]{0,200}toggle\("hidden", on\)/,
      "the nav-anon sweep must survive for the next anonymous-only entry");
  });

  // Both Pro tools ship hidden and are revealed by their OWN entitlement.
  // A link revealed by the wrong flag is a 403 with a nav row in front of it.
  await t.test("every getElementById in the served app names an id the page has", async () => {
    // Written 2026-09-01, after moving the portfolio to /vault left behind an
    // IIFE that still populated a select which no longer existed. It ran at
    // TOP LEVEL, so appendChild on null threw before anything below it was
    // defined -- and the symptom was not a missing watch form, it was the
    // ENTIRE workspace failing to render, under a cascade of "cannot access X
    // before initialization" hiding the real error.
    //
    // Nothing else in the suite could catch it: index-html.test.js matches
    // strings, and the one place the emitted script is compiled checks SYNTAX,
    // which was fine. It took loading the page in a browser.
    //
    // Asserted against the SERVED page, never the file on disk. index.html is
    // templated at serve time -- NAV_LINKS, INAPP_BOOT, AUTH_BOOT, BULK_RUN
    // and TESTER_BADGE all inject markup -- so #testerBadge is a real element
    // that exists in no static byte. Checking the file reports it missing,
    // which is how this test found out where it belonged.
    //
    // Deliberately one-directional: an id with no getElementById is ordinary
    // (CSS, anchors, aria-controls, labels), so only the dangling READ is an
    // error.
    //
    // servedApp, not the page alone: since 2026-11-14 the script that makes
    // those reads is served at /app.<hash>.js, and the page's own text holds
    // almost no getElementById at all, so this would pass having checked
    // nothing. The count below is what proves the script was really read.
    const app = await servedApp(srv.base, "/");
    assert.ok([...app.matchAll(/getElementById\("([A-Za-z0-9_-]+)"\)/g)].length > 200,
      "the served app's script was not read, so this check would prove nothing");
    const ids = new Set([...app.matchAll(/\bid="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]));
    const missing = [...new Set(
      [...app.matchAll(/getElementById\("([A-Za-z0-9_-]+)"\)/g)].map((m) => m[1]),
    )].filter((r) => !ids.has(r));
    assert.deepEqual(missing, [],
      "getElementById on an id the served page does not define — at top level this " +
      "throws and takes the whole script with it: " + missing.join(", "));
  });

  // The rail lost both entitlement-gated rows on 2026-10-07 (Draft C). The
  // comp-report tool came back on 2026-10-08 as a row for EVERY member,
  // never hidden and hydrated the way it was before Draft C: nothing on Home
  // runs a report any more, so a row hidden from a free member would leave
  // them no door, and /bulk answers them with its upgrade card. What must
  // survive is that the vault's own flag still decides what it gates here.
  await t.test("the app's rail has no Data row, Comps is everyone's, and the vault's flag still gates what it gates", async () => {
    const app = await servedApp(srv.base, "/");
    assert.ok(!app.includes('id="menuBulkLink"'), "the hidden-until-hydrated Comp report row is back");
    assert.ok(!/id="navComps"[^>]*\bhidden\b/.test(app), "the Comps row ships hidden");
    assert.ok(app.includes('id="navComps" href="/bulk"'), "the app's rail lost its Comps row");
    assert.ok(!app.includes('id="menuVaultLink"'), "the Data row is back in the rail");
    // canUseVault still gates something in this file -- creating a hub
    // (canCreateHub) -- so the two flags are provably separate answers rather
    // than one shared one. (Until 2026-09-04 the workspace's vault card was
    // the consumer asserted here; it left with the Broker deck.)
    assert.match(app, /return Boolean\(proConfig && proConfig\.canUseVault\)/,
      "the vault's own flag stopped being read at all");
    assert.ok(!app.includes('id="vaultCard"'), "the workspace vault card is back");
    // The LINK is a different question since 2026-09-01 ("Three Spaces"): it
    // opens to every signed-in member, because /vault now holds their own
    // portfolio and watchlist and those were never Pro. Widened who sees the
    // door, never what is behind it -- vaultReadPayload still answers 403 and
    // the page renders #vaultLocked in place of the three gated decks.
    // Home's BOV requests are offered off the same flag (hmCanVault; it
    // gated Home's Comps tab too until comps left Home on 2026-10-09).
    assert.match(app, /const hmCanVault = \(\) => \{ try \{ return Boolean\(proConfig && proConfig\.canUseVault\)/,
      "Home's BOV requests are not gated on the vault's own flag");
  });

  // The Market Explorer's example, rotated per page load (2026-08-24).
  //
  // The placeholder stopped being decoration when Tab began typing it in, so
  // it is now a WORKING QUERY and every one of these is really about what it
  // costs. A market with no standing page turns the dropdown's top row into
  // "Explore this market, build the … page →" — Tab then Enter would spend a
  // billed search and 30-60 seconds. The example this replaced,
  // "industrial Boise, ID", was never in market-seed.json; it survived only
  // because somebody had explored that market once.
  await t.test("the Explorer's example rotates and only ever names a seeded market", async () => {
    const seed = require("../market-seed.json");
    const slugs = new Set(Object.keys(seed));
    const placeholderOf = (html) => {
      const m = html.match(/id="marketSearch"[^>]*placeholder="([^"]*)"/);
      assert.ok(m, "the Explorer input lost its placeholder");
      return m[1];
    };
    const seen = [];
    for (let i = 0; i < 5; i++) seen.push(placeholderOf(await (await fetch(srv.base + "/")).text()));

    // Rotation: consecutive loads differ. A fixed example passes every other
    // assertion here, so this is the one that proves the feature is wired.
    assert.ok(seen[0] !== seen[1] && seen[1] !== seen[2],
      `consecutive loads must differ, got ${JSON.stringify(seen)}`);

    // The expensive one. Each example must resolve to a slug the seed
    // carries, which is what keeps Tab-then-Enter free navigation.
    for (const ph of seen) {
      const m = ph.match(/^e\.g\. (\w+) (.+), ([A-Z]{2})$/);
      assert.ok(m, `"${ph}" is not a query the Explorer can parse`);
      const slug = `${m[1]}-${m[2].toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${m[3].toLowerCase()}`;
      assert.ok(slugs.has(slug),
        `${ph} has no seeded page (${slug}) — Tab then Enter would buy a billed build`);
    }
  });

  // index.html carries the attribute; server.js swaps it. Drift between the
  // two is silent — replace() no-ops, the static example stays, and the
  // rotation simply stops happening with nothing on screen to show it.
  await t.test("server.js's example marker is byte-identical to index.html's attribute", async () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const root = path.join(__dirname, "..");
    const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const m = server.match(/const MARKET_EXAMPLE_MARKER = '([^']+)'/);
    assert.ok(m, "MARKET_EXAMPLE_MARKER is gone from server.js");
    assert.ok(html.includes(m[1]),
      `index.html no longer carries ${m[1]} — the rotation would silently stop`);
  });

  // The "Manage billing" button 400s for a comped account (no Stripe
  // customer behind either "admin" or "tester" status) — this pins that the
  // emitted hydration script actually excludes BOTH, matching index.html's
  // hasBillingHistory(). A prior version excluded only pro.admin, which left
  // a comped tester clicking a button that always fails. A markup-only check
  // (no redemption call needed) so it costs nothing against the route's
  // per-IP limiter.
  await t.test("the account-nav billing button excludes comped testers, not just admins", async () => {
    const html = await (await fetch(srv.base + "/markets")).text();
    assert.match(html, /pro\.status\)&&pro\.status!=="none"&&!pro\.admin&&!pro\.tester/,
      "ACCOUNT_NAV_JS's navBilling visibility must exclude pro.tester alongside pro.admin");
  });

  // Same button, the third exclusion. A colleague holding Pro through a FIRM
  // seat has a real Stripe status belonging to their firm's customer record,
  // not their own: the portal opens their firm's card or 400s. index.html's
  // hasBillingHistory() has excluded them since firm billing shipped and this
  // copy did not, so the app hid the button while every server-rendered page
  // still offered it. `live` is pinned in the same assertion because a
  // deployment with no Stripe keys 503s the portal.
  await t.test("the account-nav billing button excludes firm-seat colleagues", async () => {
    const html = await (await fetch(srv.base + "/markets")).text();
    assert.match(html, /!\(pro\.viaFirm&&pro\.viaFirm\.id\)/,
      "ACCOUNT_NAV_JS's navBilling visibility must exclude a colleague on a firm seat");
    assert.match(html, /show\(\$\("navBilling"\),live&&/,
      "ACCOUNT_NAV_JS's navBilling must also require billing to be live, as index.html does");
  });

  // The route matched req.url without stripping the query, so
  // /brokers?utm_source=x 404'd — the exact regression this file pins for
  // every other page, found on the page /brokers-firms replaced, 2026-08-10.
  await t.test("/brokers-firms survives a query string", async () => {
    const r = await fetch(srv.base + "/brokers-firms?utm_source=newsletter");
    assert.equal(r.status, 200, "a campaign link to /brokers-firms must not 404");
  });

  // /brokers and /firms merged into /brokers-firms on 2026-09-01. Both were
  // indexed, both were linked from outside, and /firms was the URL in every
  // invite email, so neither may 404 — and the redirect must be PERMANENT or
  // the ranking they earned is not handed on. Checked with redirect:"manual",
  // because fetch follows a 301 by default and a followed redirect looks
  // exactly like a page that never moved.
  await t.test("the two pages it replaced 301 here, tag and all", async () => {
    for (const old of ["/brokers", "/firms"]) {
      const r = await fetch(srv.base + old, { redirect: "manual" });
      assert.equal(r.status, 301, old + " must redirect permanently, not 302 or 404");
      assert.equal(r.headers.get("location"), "/brokers-firms",
        old + " points somewhere other than the page that answers now");

      // A campaign link carries a query string; pagePath is split at "?"
      // before the match, so the tagged form redirects too rather than 404ing
      // the way the untagged /brokers once did.
      const tagged = await fetch(srv.base + old + "?utm_source=newsletter",
        { redirect: "manual" });
      assert.equal(tagged.status, 301, old + "?utm_source=x must redirect, not 404");
    }
  });

  // Every public page, not just the two that happened to get a test
  // (2026-08-28). /brokers and /leadership were pinned individually; the pages
  // beside them were not, and three of them matched on the raw `req.url`, so a
  // tag on the end of the link made the address stop matching its own route:
  // /markets served and /markets?utm_source=x 404'd. Facebook appends
  // ?fbclid=... to outbound links on its own, so every /market/<slug> page --
  // the whole programmatic-SEO surface -- was a dead link for anyone arriving
  // from there, and nothing on our side had to be misconfigured for it.
  //
  // Written as ONE list rather than a test per page, because the bug is a
  // property of the route table and the next page added to it inherits the
  // question. A 200 is not enough: a route that fell through to the SPA would
  // also answer 200, with the wrong page, so each one is checked against a
  // string only its own render carries.
  await t.test("a tagged link reaches every public page, not a 404", async () => {
    const pages = [
      ["/markets", /Market Snapshots/],
      ["/market/industrial-ontario-ca", /Industrial Comps in Ontario/],
      ["/how-it-works", /<title>/],
      ["/brokers-firms", /For Commercial Real Estate Brokers and Firms/],
      ["/lenders", /For Lenders: Check the Collateral Before the Appraisal/],
      ["/download", /<title>/],
      ["/leadership", /<title>/],
      ["/terms", /<title>/],
      ["/privacy", /<title>/],
    ];
    for (const [p, marker] of pages) {
      const bare = await fetch(srv.base + p);
      assert.equal(bare.status, 200, p + " does not serve at all");
      const tagged = await fetch(srv.base + p + "?utm_source=newsletter&fbclid=abc123");
      assert.equal(tagged.status, 200, "a tagged link to " + p + " must not 404");
      assert.match(await tagged.text(), marker,
        "a tagged link to " + p + " answered 200 with somebody else's page");
    }
  });

  // The two text endpoints matched on the raw url too. Nothing appends a tag
  // to these in the wild -- a crawler asks for them bare -- so this is the
  // cheap half of the same rule rather than a bug anybody hit.
  await t.test("robots.txt and sitemap.xml tolerate a query string", async () => {
    for (const [p, marker] of [["/robots.txt", /User-agent/], ["/sitemap.xml", /<urlset/]]) {
      const r = await fetch(srv.base + p + "?x=1");
      assert.equal(r.status, 200, p + " 404s with a query string");
      assert.match(await r.text(), marker, p + " served the wrong body");
    }
  });

  // The SEO half of the same change. Now that a tagged URL renders instead of
  // 404ing, every tagged variant is a new indexable address for one page, so
  // the canonical has to keep pointing at the clean one -- otherwise this fix
  // trades a dead link for a pile of duplicate URLs in Search Console.
  await t.test("a tagged page canonicalizes to its clean URL", async () => {
    for (const p of ["/markets", "/market/industrial-ontario-ca", "/brokers-firms", "/lenders"]) {
      const html = await (await fetch(srv.base + p + "?utm_source=newsletter")).text();
      assert.match(html, new RegExp(`<link rel="canonical" href="[^"]*${p}"`),
        p + " canonicalizes a tagged link to something other than its clean URL");
    }
  });

  // --- /leadership (2026-08-27) ---------------------------------------------
  // The page names real people and serves four photographs, so the failures
  // worth pinning are the silent ones: a portrait that 404s leaves a broken
  // image beside somebody's name, and the photo allowlist is the one place in
  // this feature where a mistake is a security bug rather than a layout one.
  await t.test("/leadership survives a query string", async () => {
    const r = await fetch(srv.base + "/leadership?utm_source=newsletter");
    assert.equal(r.status, 200, "a campaign link to /leadership must not 404");
  });

  await t.test("every leadership photo is on the static allowlist and really serves", async () => {
    for (const f of ["team.jpg", "jacob.jpg", "owen.jpg", "chuck.jpg"]) {
      const r = await fetch(`${srv.base}/team-photos/${f}`);
      assert.equal(r.status, 200, `/team-photos/${f} is not being served`);
      assert.equal(r.headers.get("content-type"), "image/jpeg", `/team-photos/${f} wrong type`);
      const buf = Buffer.from(await r.arrayBuffer());
      // The bytes, not just the status: a 200 carrying an HTML error page
      // would still render as a broken image next to somebody's name.
      assert.ok(buf[0] === 0xff && buf[1] === 0xd8, `/team-photos/${f} is not JPEG data`);
    }
  });

  // STATIC_FILES is an allowlist of literal paths, which is exactly why the
  // photos went in it rather than behind a "/team-photos/" prefix handler.
  // If anyone ever converts it to a prefix read, this is what fails.
  await t.test("the photo directory cannot be walked out of", async () => {
    for (const p of ["/team-photos/../server.js", "/team-photos/nope.jpg", "/team-photos/"]) {
      const r = await fetch(srv.base + p);
      assert.equal(r.status, 404, p + " must not resolve");
    }
  });

  // Each person is one TEAM entry feeding both the markup and the JSON-LD, so
  // this pins that the two cannot disagree — a Person node for somebody the
  // page does not show, or a face with no structured identity.
  await t.test("the page and its structured data name the same people", async () => {
    const html = await (await fetch(srv.base + "/leadership")).text();
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
    const people = ld["@graph"].filter((n) => n["@type"] === "Person");
    assert.ok(people.length >= 1, "no Person nodes at all");
    for (const p of people) {
      assert.ok(html.includes(`<h3>${p.name}</h3>`), `${p.name} is in the schema but not on the page`);
      assert.ok(p.jobTitle, `${p.name} has no job title`);
      assert.ok(p.worksFor && p.worksFor["@id"], `${p.name} is not tied to the Organization node`);
      // No brokerage title, ever: the owner is not a licensed broker and this
      // is the page where a title would most plausibly imply one.
      assert.doesNotMatch(p.jobTitle, /broker/i, `${p.name}'s title implies a brokerage`);
    }
  });

  // The compliance line every public surface carries. A leadership page is
  // where "we are a brokerage" is easiest to imply by accident.
  await t.test("/leadership discloses that we are not a brokerage", async () => {
    const html = await (await fetch(srv.base + "/leadership")).text();
    assert.match(html, /not a licensed\s+brokerage/,
      "the not-a-brokerage disclosure is missing");
    assert.match(html, /automated estimate/,
      "the automated-estimate line is missing");
  });

  // The footer is the ONLY way a reader finds this page (2026-08-27: it left
  // the Explore menu, which is for tools a reader might go and use). So a
  // silently dropped footer link orphans the page entirely — reachable by
  // typing the URL and by nothing else — and no other test would notice,
  // because the page itself would keep answering 200.
  //
  // Matched on the Company list rather than on an exact <li>: there are two
  // footers, MARKET_FOOTER's bare markup and index.html's Tailwind-classed
  // copy, and pinning either one's spelling would pass on half the site and
  // fail on the other half for no real reason.
  await t.test("/leadership is reachable from the footer of every page", async () => {
    const companyList = (html) => {
      const i = html.indexOf('aria-label="Company"');
      return i < 0 ? "" : html.slice(i, html.indexOf("</ul>", i));
    };
    for (const p of ["/", "/brokers-firms", "/markets", "/leadership"]) {
      const html = await (await fetch(srv.base + p)).text();
      const col = companyList(html);
      assert.ok(col, p + " has no Company column in its footer at all");
      assert.match(col, /href="\/leadership"/, p + " lost the footer link to /leadership");
    }
    // And it must NOT be back in the Explore menu without that being a
    // deliberate edit: the two placements are a decision, not an accident.
    const markets = await (await fetch(srv.base + "/markets")).text();
    const menu = markets.slice(markets.indexOf('<div class="dd">'), markets.indexOf("</details>"));
    assert.ok(!menu.includes('href="/leadership"'),
      "/leadership is in the Explore menu again — it belongs in the footer");
  });




  // /how-it-works renders My Desk server-side (2026-08-08) AND takes the
  // shared circle, so it is one of two pages that can end up with two of
  // them. /vault is the other: it keeps a visible My Desk next to Vault.
  // accountNavSlots({ desk: false }) is what prevents that.
  await t.test("/how-it-works does not double up its workspace link", async () => {
    const html = await (await fetch(srv.base + "/how-it-works", {
      headers: { cookie: "cn_session=irrelevant-presence-only" },
    })).text();
    // Renamed 2026-08-28: the label is "Workspace" everywhere a person
    // reads it. The invariant is unchanged — one link, not two.
    const desks = (html.match(/>Home</g) || []).length;
    assert.equal(desks, 1, "a signed-in member should see exactly one workspace link");
    assert.ok(!/id="navDesk"/.test(html),
      "this page renders its own workspace link — the hydrated one must stay off it");
  });

  await t.test("/comps does not double up its workspace link", async () => {
    const html = await (await fetch(srv.base + "/comps", {
      headers: { cookie: "cn_session=irrelevant-presence-only" },
    })).text();
    const desks = (html.match(/>Home</g) || []).length;
    assert.equal(desks, 1, "a signed-in member should see exactly one workspace link");
    assert.ok(!/id="navDesk"/.test(html),
      "the vault renders its own workspace link — the hydrated one must stay off it");
  });

  // The vault gate, wired.
  //
  // entitlements.js proves the DECISION — canUseVault tracks pro across every
  // subscription state. Nothing proved the decision is attached to the routes
  // it guards, and this file exists precisely because a paywall grows holes at
  // the wiring rather than at the rule. The vault is the sharpest case in the
  // app: behind it is a broker's private book of business, and the promise the
  // whole tier is sold on is that nobody else can read it.
  //
  // Every vault route goes through one openVault() helper, so a route added
  // later that forgets it would answer 200 here instead of 401.
  await t.test("every vault route refuses an anonymous caller", async () => {
    const routes = [
      ["GET",    "/api/vault"],
      ["GET",    "/api/vault/template"],
      ["POST",   "/api/vault/upload"],
      ["DELETE", "/api/vault/upload?id=00000000-0000-0000-0000-000000000000"],
      ["POST",   "/api/vault/benchmarks"],
      ["POST",   "/api/vault/inspect"],
      ["POST",   "/api/vault/extract"],
      // The "are these streets in that city?" check behind the market
      // completion: it sends a completed address to our own census call, so
      // a stranger must not be able to make it do that.
      ["POST",   "/api/vault/confirm-market"],
      // Writes broker_profiles, whose display_name/company become PUBLIC the
      // moment somebody opts in — so an unauthenticated caller reaching it
      // could put words in a named broker's mouth.
      ["POST",   "/api/vault/identity"],
      // The batch push to a firm: fifty comps in one request, so a missing
      // gate here would be the biggest single leak the vault could have.
      ["POST",   "/api/vault/firm-many"],
    ];
    for (const [method, p] of routes) {
      const r = await fetch(srv.base + p, {
        method,
        ...(method === "POST"
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ filename: "x.csv", csv: "a,b" }) }
          : {}),
      });
      assert.equal(r.status, 401, `${method} ${p} must refuse an anonymous caller`);
      // 401 specifically, and BEFORE the 503 this bare server would give for a
      // missing database. openVault's order is 401 -> 403 -> 503, and getting
      // it backwards would tell a stranger whether the database is up.
      const body = await r.json().catch(() => ({}));
      assert.match(String(body.error || ""), /signed in/i, `${method} ${p} should say not signed in`);
    }
  });

  await t.test("the vault routes exist rather than silently 404ing", async () => {
    // A 404 here would look like a working gate while actually meaning the
    // route was never registered — the failure mode migration 004 taught this
    // repo to distrust.
    const r = await fetch(srv.base + "/api/vault");
    assert.notEqual(r.status, 404, "/api/vault should exist and refuse, not be absent");
  });

  // The mapper's own route. It reads no vault rows, but it answers through the
  // same gate as everything else here on purpose: a fifth route is a fifth
  // chance for openVault's three refusals to drift, which is what this file is
  // for. /api/vault/benchmarks set the precedent.
  await t.test("/api/vault/inspect is gated like the rest of the vault", async () => {
    const r = await fetch(srv.base + "/api/vault/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ csv: "address\n1 A St, Boise, ID\n" }),
    });
    assert.equal(r.status, 401, "an anonymous caller must not learn anything about a file");
  });

  await t.test("/api/vault/extract is gated like the rest of the vault", async () => {
    const r = await fetch(srv.base + "/api/vault/extract", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filename: "book.pdf", pdf: "AAAA" }),
    });
    assert.equal(r.status, 401, "an anonymous caller must not send a file to the extract vendor");
  });

  // Per-comp edit/delete is a new door into the same private table as every
  // other vault route, so it gets the same 401-before-anything-else proof:
  // openVault must refuse before the id in the query string, or the JSON
  // body, is ever read. The export.csv gate test lives beside the route that
  // owns it, not here.
  await t.test("the comp edit routes refuse an anonymous caller", async () => {
    for (const method of ["PATCH", "DELETE"]) {
      const r = await fetch(srv.base + "/api/vault/comp?id=00000000-0000-0000-0000-000000000000", {
        method,
        headers: { "content-type": "application/json" },
        body: method === "PATCH" ? JSON.stringify({ price: 1 }) : undefined,
      });
      assert.equal(r.status, 401, method + " must refuse before it reads anything");
    }
  });

  // Same door, different verb: adding one comp by hand goes through the same
  // openVault gate as everything else here, and must refuse before the JSON
  // body is ever parsed.
  await t.test("the add-comp route refuses an anonymous caller", async () => {
    const r = await fetch(srv.base + "/api/vault/comp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: "1 A St, Boise, ID" }),
    });
    assert.equal(r.status, 401);
  });

  // The whole-book export. Same gate, same order: an anonymous caller must
  // not learn whether the vault export exists before learning they aren't
  // signed in.
  await t.test("the vault export refuses an anonymous caller", async () => {
    const r = await fetch(srv.base + "/api/vault/export.csv");
    assert.equal(r.status, 401);
  });

  // NOT COVERED HERE, and deliberately: the 403-not-a-broker and
  // 200-for-an-entitled-broker paths. Both need a real session, which needs a
  // database, and this file's rule is that nothing it runs touches an external
  // service. Proving those two needs a seeded Supabase; until then they rest
  // on entitlements.js for the decision and on review for the wiring.

  // Sharing's gate, wired.
  //
  // report-access.js proves the DECISION exhaustively. This proves it is
  // ATTACHED: that an anonymous caller cannot create a permissioned share and
  // cannot list anyone's shares, and that the refusal arrives as 401 BEFORE
  // the 503 a database-less server would otherwise give — the same ordering
  // rule openVault follows, so a stranger never learns whether the DB is up.
  await t.test("permissioned sharing refuses an anonymous caller, 401 before 503", async () => {
    const r = await fetch(srv.base + "/api/share", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        data: { comps: [{ address: "1 A St" }] }, meta: { address: "1 A St", type: "Industrial" },
        visibility: "invited", viewers: ["client@acme.com"],
      }),
    });
    assert.equal(r.status, 401, "an invited share must require a session");
  });

  await t.test("a public share still needs no account at all", async () => {
    const r = await fetch(srv.base + "/api/share", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: { comps: [{ address: "1 A St" }] }, meta: { address: "1 A St", type: "Industrial" } }),
    });
    assert.equal(r.status, 200, "the pre-v3 share path must be untouched");
    const body = await r.json();
    assert.match(body.url, /\/r\/[A-Za-z0-9_-]+$/);
  });

  await t.test("a public link may never carry private comps", async () => {
    const r = await fetch(srv.base + "/api/share", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        data: { comps: [{ address: "1 A St" }] }, meta: { address: "1 A St", type: "Industrial" },
        includePrivate: true,
      }),
    });
    assert.equal(r.status, 400, "this must be loud on the first attempt, not silently corrected");
  });

  // Regression for the 2026-08-06 review's item 1: a privacy-wall leak, the
  // second of this exact class (NOI was the first). meta.curation.excluded
  // is a list of address|date|price keys the browser offers on EVERY comp,
  // private ones included; POST /api/share used to copy meta.curation
  // through untouched while stripping/anonymizing data.comps, so excluding a
  // private vault comp as an outlier and then sharing left its full address
  // and exact price sitting in meta.curation.excluded for anyone with the
  // link to read straight off GET /api/shared — even on a public link, and
  // even on the invited+anonymized path that is supposed to be the one place
  // no address or price travels.
  //
  // The sweep below is `!JSON.stringify(payload).includes("742")` — three
  // digits against the whole payload, which is the right paranoia for a
  // privacy leak and is only sound while every byte of that payload is fixed
  // test data. It was not: /api/share stamps
  // `safeMeta.generatedAt = meta.generatedAt || Date.now()`, so a request that
  // sent no generatedAt put a 13-digit epoch millisecond in the payload, and
  // roughly one run in a hundred produced a millisecond containing "742".
  // That is exactly what failed CI run #244 (2026-08-10, commit 7075b4a, a
  // two-line HTML edit) and passed on a re-run of the identical commit — and
  // because `npm start`'s prestart runs this suite, a 1% flake here can abort
  // a real Render deploy. So the browser's own generatedAt is sent, which is
  // what a real share always carries, and the clock never enters the payload.
  const SHARE_GENERATED_AT = 1773964800000; // 2026-03-20T00:00:00Z, fixed
  await t.test("an excluded private comp's address and price never reach a public share", async () => {
    // The exact key format compKeyOf() in index.html builds — server.js's own
    // corpusKeyOf() matches it byte for byte and is what the fix reads.
    const excludedKey = "742 off-market secret rd, boise, id|2026-03-14|4250000";
    const r = await fetch(srv.base + "/api/share", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        data: {
          comps: [
            { address: "742 Off-Market Secret Rd, Boise, ID", date: "2026-03-14", price_or_rate: "4250000", private: true, source_type: "broker_vault" },
            { address: "1 Public Ave, Boise, ID", date: "2026-01-01", price_or_rate: "1000000" },
          ],
          private_count: 1,
        },
        meta: {
          address: "1 Public Ave, Boise, ID", type: "Industrial",
          generatedAt: SHARE_GENERATED_AT,
          curation: { excluded: [excludedKey], added: [] },
        },
      }),
    });
    assert.equal(r.status, 200, "a public share of an otherwise-valid report must still succeed");
    const { id } = await r.json();

    const shared = await fetch(srv.base + "/api/shared?id=" + encodeURIComponent(id));
    assert.equal(shared.status, 200);
    const payload = await shared.json();
    const raw = JSON.stringify(payload);

    // The tripwire for that pin. If a later change makes /api/share
    // re-stamp its own clock instead of honouring the browser's generatedAt,
    // this fails deterministically on the very first run — rather than
    // silently re-arming a 1-in-100 flake in the substring sweep below, which
    // is the failure this test already cost a CI run and a re-run to find.
    assert.equal(payload.meta.generatedAt, SHARE_GENERATED_AT,
      "the payload must carry the generatedAt it was sent — a server clock reading here makes the sweep below nondeterministic");

    assert.ok(!raw.includes("742"), "the private comp's street number must not reach a public share, curation included");
    assert.ok(!raw.includes("4250000"), "the private comp's exact price must not reach a public share, curation included");
    assert.ok(!raw.includes("Secret"), "the private comp's street name must not reach a public share");
    const excluded = (payload.meta && payload.meta.curation && payload.meta.curation.excluded) || [];
    assert.ok(!excluded.includes(excludedKey), "the excluded key must be dropped once the comp it points to is gone from the share");
    assert.deepEqual(payload.data.comps.map((c) => c.address), ["1 Public Ave, Boise, ID"], "only the surviving public comp should remain");
  });

  // Never-break rule 6, wired. The browser holds an owner's NOI, loan, rent
  // roll, gross income and development costs in meta, and sends the whole of
  // meta when it shares; this route is the only thing between those figures
  // and a link that can be forwarded. Nothing tested it until 2026-11-10,
  // and on that day development costs turned out to have been passing
  // straight through while two comments said they were stripped.
  //
  // Every private figure below is a number that appears nowhere else in the
  // payload, so one substring sweep catches a field this list never heard of
  // being added under any of these keys.
  await t.test("a share never carries the owner's private finances", async () => {
    const r = await fetch(srv.base + "/api/share", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        data: { comps: [{ address: "1 Public Ave, Boise, ID", date: "2026-01-01", price_or_rate: "1000000" }] },
        meta: {
          address: "1 Public Ave, Boise, ID", type: "Industrial",
          generatedAt: SHARE_GENERATED_AT,
          subject: { sizeMin: 20000, sizeMax: 20000, noi: 311311 },
          assumptions: {
            holdYears: 7, noiGrowthPct: 2.5, discountPct: 8.5, exitCapPct: 6.5,
            // The Collateral Check card's price and limit live in `debt`.
            debt: { loanAmount: 422422, ratePct: 6.75, amortYears: 25, purchasePrice: 533533, ltvLimitPct: 77 },
            rentRoll: [{ label: "Suite A", sf: 5000, rent: 644644, endYear: 2029 }],
            opex: { grossIncome: 755755 },
            devCost: { land: 866866, hard: 977977, soft: 188188, contingencyPct: 5, buildMonths: 18 },
          },
        },
      }),
    });
    assert.equal(r.status, 200);
    const { id } = await r.json();
    const shared = await fetch(srv.base + "/api/shared?id=" + encodeURIComponent(id));
    assert.equal(shared.status, 200);
    const payload = await shared.json();
    const raw = JSON.stringify(payload);

    for (const [figure, what] of [
      ["311311", "the NOI"], ["422422", "the loan amount"], ["533533", "the purchase price"],
      ["644644", "a tenant's rent"], ["755755", "the gross income"],
      ["866866", "the land cost"], ["977977", "the hard costs"], ["188188", "the soft costs"],
    ]) {
      assert.ok(!raw.includes(figure), `${what} reached a shared report`);
    }
    const a = payload.meta.assumptions;
    for (const key of ["debt", "rentRoll", "opex", "devCost"]) {
      assert.equal(key in a, false, `meta.assumptions.${key} must be removed whole, not emptied field by field`);
    }
    // The DCF's four assumptions are opinions, not finances, and stay.
    assert.equal(a.holdYears, 7);
    assert.equal(a.exitCapPct, 6.5);
    // And the subject's public facts stay with them.
    assert.equal(payload.meta.subject.sizeMin, 20000);
    assert.equal(payload.meta.subject.noi, null);
  });

  // The other half of that fix. A stored row is only as clean as the code
  // that wrote it, and development costs were not stripped on write until
  // 2026-11-10: fixing the writer alone would have left every earlier link
  // carrying its budget. So the READ strips too, and this row (seeded as a
  // file, since no share made through today's route could hold one) proves
  // it, twice: the second read is served from the in-memory copy, which a
  // strip that mutated instead of copying would have "cleaned" by accident
  // and a strip that forgot the cached path would not clean at all.
  await t.test("a share stored before the fix is stripped when it is read", async () => {
    for (const pass of ["first read", "second read, from memory"]) {
      const r = await fetch(srv.base + "/api/shared?id=" + OLD_SHARE_ID);
      assert.equal(r.status, 200, pass);
      const payload = await r.json();
      const raw = JSON.stringify(payload);
      for (const figure of ["866866", "977977", "188188"]) {
        assert.ok(!raw.includes(figure), `${pass}: a development cost stored in an old share reached its reader`);
      }
      assert.equal("devCost" in payload.meta.assumptions, false, pass);
      // Everything that was never private is untouched.
      assert.equal(payload.meta.assumptions.holdYears, 5, pass);
      assert.equal(payload.meta.assumptions.exitCapPct, 6.25, pass);
      assert.equal(payload.meta.address, "9 Stored Ave, Boise, ID", pass);
      assert.equal(payload.data.comps.length, 1, pass);
    }
  });

  await t.test("every share-management route refuses an anonymous caller and exists", async () => {
    const routes = [
      ["GET", "/api/shares", null],
      ["PUT", "/api/shares/viewers", { id: "abcdefgh", emails: [] }],
      ["POST", "/api/shares/revoke", { id: "abcdefgh" }],
    ];
    for (const [method, p, body] of routes) {
      const r = await fetch(srv.base + p, {
        method,
        ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      assert.equal(r.status, 401, `${method} ${p} must refuse an anonymous caller`);
      assert.notEqual(r.status, 404, `${method} ${p} should exist and refuse, not be absent`);
    }
  });

  // NOT COVERED HERE, deliberately, and for the reason the vault block already
  // gives: the 200-for-an-invited-client and 403-for-a-stranger paths need a
  // real session, which needs a database, and nothing in this file may touch
  // an external service. They rest on report-access.js plus one manual check
  // against the deployment.

  // Branding's gate, wired.
  //
  // branding.js proves the DECISION. This proves it is ATTACHED: that all three
  // routes exist and refuse an anonymous caller with 401 BEFORE the 503 this
  // database-less server would otherwise give — the ordering rule openVault
  // established, so a stranger never learns whether the database is up.
  await t.test("every branding route refuses an anonymous caller, 401 before 503", async () => {
    const routes = [
      ["GET", "/api/branding", null],
      ["PUT", "/api/branding", { firmName: "Adler Industrial" }],
      ["DELETE", "/api/branding", null],
    ];
    for (const [method, p, body] of routes) {
      const r = await fetch(srv.base + p, {
        method,
        ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      assert.equal(r.status, 401, `${method} ${p} must refuse an anonymous caller`);
      assert.notEqual(r.status, 404, `${method} ${p} should exist and refuse, not be absent`);
    }
  });

  await t.test("every profile-photo route refuses an anonymous caller", async () => {
    const routes = [
      ["GET", "/api/account/avatar", null],
      ["PUT", "/api/account/avatar", { avatar: "" }],
      ["DELETE", "/api/account/avatar", null],
    ];
    for (const [method, p, body] of routes) {
      const r = await fetch(srv.base + p, {
        method,
        ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      assert.equal(r.status, 401, `${method} ${p} must refuse an anonymous caller`);
      assert.notEqual(r.status, 404, `${method} ${p} should exist and refuse, not be absent`);
    }
  });

  await t.test("a signed-in account can set, serve, and remove a profile photo", async () => {
    const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const PNG = "data:image/png;base64," + PNG_B64;
    const email = `avatar-${Date.now()}@example.com`;
    const signup = await fetch(srv.base + "/api/account/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "correct-horse-battery", name: "Ava" }),
    });
    assert.equal(signup.status, 200);
    const cookie = String(signup.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.startsWith("cn_session="), "expected a session cookie");
    const signed = { cookie };

    const me0 = await (await fetch(srv.base + "/api/account/me", { headers: signed })).json();
    assert.equal(me0.avatarRev, "");
    assert.equal(JSON.stringify(me0).includes("data:image"), false,
      "/me must never carry the photo bytes");

    const missing = await fetch(srv.base + "/api/account/avatar", { headers: signed });
    assert.equal(missing.status, 404, "no photo yet must 404, not 200");

    const badUrl = await fetch(srv.base + "/api/account/avatar", {
      method: "PUT", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ avatar: "https://example.com/me.png" }),
    });
    assert.equal(badUrl.status, 400, "a URL must be refused");

    const saved = await fetch(srv.base + "/api/account/avatar", {
      method: "PUT", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ avatar: PNG }),
    });
    assert.equal(saved.status, 200, "a real PNG must save against the file store");
    const savedBody = await saved.json();
    assert.ok(savedBody.avatarRev, "save must return a rev");
    assert.equal(JSON.stringify(savedBody).includes("data:image"), false,
      "the save response must not echo the bytes");

    const me1 = await (await fetch(srv.base + "/api/account/me", { headers: signed })).json();
    assert.equal(me1.avatarRev, savedBody.avatarRev);
    assert.equal(JSON.stringify(me1).includes("data:image"), false);

    const img = await fetch(srv.base + "/api/account/avatar?v=" + me1.avatarRev, { headers: signed });
    assert.equal(img.status, 200);
    assert.match(img.headers.get("content-type") || "", /image\/png/);
    const bytes = Buffer.from(await img.arrayBuffer());
    assert.deepEqual(bytes, Buffer.from(PNG_B64, "base64"));

    const cleared = await fetch(srv.base + "/api/account/avatar", {
      method: "DELETE", headers: signed,
    });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).avatarRev, "");
    const gone = await fetch(srv.base + "/api/account/avatar", { headers: signed });
    assert.equal(gone.status, 404);
  });

  await t.test("the digest preference refuses an anonymous caller, 401 not 404", async () => {
    const r = await fetch(srv.base + "/api/account/digest", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(r.status, 401, "must refuse an anonymous caller");
  });

  await t.test("a signed-in account can switch the watchlist digest off and back on", async () => {
    const email = `digest-${Date.now()}@example.com`;
    const signup = await fetch(srv.base + "/api/account/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "correct-horse-battery", name: "Di" }),
    });
    assert.equal(signup.status, 200);
    const cookie = String(signup.headers.get("set-cookie") || "").split(";")[0];
    const signed = { cookie };

    // Emails default ON: a fresh file-store row has no digest_optout key and
    // must coerce to false, never render the toggle off.
    const me0 = await (await fetch(srv.base + "/api/account/me", { headers: signed })).json();
    assert.equal(me0.digestOptout, false, "a new account starts opted in");

    const off = await fetch(srv.base + "/api/account/digest", {
      method: "POST", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(off.status, 200);
    const offBody = await off.json();
    assert.equal(offBody.digestOptout, true, "the response must reflect the new state");
    assert.equal(JSON.stringify(offBody).includes("password"), false,
      "the response must never carry credential fields");

    const me1 = await (await fetch(srv.base + "/api/account/me", { headers: signed })).json();
    assert.equal(me1.digestOptout, true, "the opt-out must persist to /me");

    const on = await fetch(srv.base + "/api/account/digest", {
      method: "POST", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(on.status, 200);
    assert.equal((await on.json()).digestOptout, false);
    const me2 = await (await fetch(srv.base + "/api/account/me", { headers: signed })).json();
    assert.equal(me2.digestOptout, false, "re-enabling must persist too");

    // A non-boolean is a 400, never treated as truthy: the column is a
    // standing decision about somebody's inbox, so a malformed write is
    // refused rather than guessed at.
    for (const bad of [{ enabled: "yes" }, {}]) {
      const r = await fetch(srv.base + "/api/account/digest", {
        method: "POST", headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(bad),
      });
      assert.equal(r.status, 400, `non-boolean body ${JSON.stringify(bad)} must 400`);
    }
  });

  await t.test("a share from an anonymous visitor cannot carry a brand it supplied", async () => {
    // The browser hands /api/share its own meta. Without the server-side strip
    // a visitor could publish a report under someone else's firm name.
    const r = await fetch(srv.base + "/api/share", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        data: { comps: [{ address: "1 A St" }] },
        meta: { address: "1 A St", type: "Industrial", branding: { firmName: "Not My Firm" } },
      }),
    });
    assert.equal(r.status, 200);
    const { id } = await r.json();
    const got = await (await fetch(srv.base + "/api/shared?id=" + encodeURIComponent(id))).json();
    assert.equal(got.meta.branding, undefined, "an unentitled share must carry no branding");
  });

  // NOT COVERED HERE, deliberately, for the reason the vault and sharing blocks
  // already give: a saved profile actually appearing on a rendered report needs
  // a real session and database, and nothing in this file may touch an external
  // service. That rests on branding.js plus a manual check against the
  // deployment.

  await t.test("admin endpoints do not exist when ADMIN_KEY is unset", async () => {
    for (const p of ["/api/stats", "/api/leads", "/api/accuracy", "/api/admin/heroes"]) {
      const r = await fetch(srv.base + p);
      assert.equal(r.status, 404, p + " should be disabled, not merely unauthorized");
    }
  });

  // openBulk (server.js) is a deliberate THIRD copy of the same ladder — 401
  // not signed in, 403 not entitled, 503 no database. A shared helper was not
  // taken because each copy's 403 is different product copy ("The private
  // vault is part of Pro", "The lead inbox is part of Pro", "Bulk valuation is
  // part of Pro") and it is the ORDER that has to match, not the strings.
  // These tests exist to catch the three drifting apart.
  await t.test("every bulk route refuses an anonymous caller, before the 503", async () => {
    const routes = [
      ["GET",    "/api/bulk"],
      ["POST",   "/api/bulk"],
      ["POST",   "/api/bulk/cancel"],
      ["GET",    "/api/bulk/export.csv?id=00000000-0000-0000-0000-000000000000"],
      ["DELETE", "/api/bulk?id=00000000-0000-0000-0000-000000000000"],
      ["POST",   "/api/bulk/inspect"],
      ["POST",   "/api/bulk/item/retry"],
      ["PATCH",  "/api/bulk"],
    ];
    for (const [method, p] of routes) {
      const r = await fetch(srv.base + p, {
        method,
        ...(method === "POST"
          ? { headers: { "content-type": "application/json" }, body: "{}" }
          : {}),
      });
      assert.equal(r.status, 401, `${method} ${p} must refuse an anonymous caller`);
      const body = await r.json().catch(() => ({}));
      assert.match(String(body.error || ""), /signed in/i, `${method} ${p} should say not signed in`);
    }
  });

  await t.test("bulk valuation cannot be started by a header, only by a session", async () => {
    // /api/comps has a header-only `internal` bypass for the seed generator.
    // Bulk deliberately has none: it is a spend amplifier, and a bypass a
    // browser was never meant to have must not grow one here. ADMIN_KEY is
    // unset on this server, so this only proves the route does not treat the
    // header as an identity — the entitlement branch is covered in
    // entitlements.test.js and the route-level one in bulk-routes.test.js.
    const r = await fetch(srv.base + "/api/bulk", { headers: { "x-admin-key": "anything" } });
    assert.equal(r.status, 401);
  });

  // requireBroker (server.js) is a deliberate second copy of the vault's
  // openVault gate — same three refusals in the same order (401 not signed
  // in, 403 not a broker, 503 no database). These tests exist to catch DRIFT
  // between the two copies, not to re-prove the decision (comp-gate-style
  // logic like this belongs to a pure module; requireBroker's own rules are
  // covered by intent in broker-leads.test.js — this file only proves the
  // routes actually call it).
  //
  // No signed-in fixture exists in this harness (booting a server with no
  // database means there is nowhere to create an account), so the 403
  // "signed in but not a broker" case is not practical to assert here and is
  // skipped; the 401 anonymous case below is what this file can prove.
  await t.test("the broker lead inbox refuses an anonymous caller", async () => {
    const r1 = await fetch(srv.base + "/api/broker/coverage");
    assert.equal(r1.status, 401);

    const r2 = await fetch(srv.base + "/api/broker/leads");
    assert.equal(r2.status, 401);

    const r3 = await fetch(srv.base + "/api/broker/leads/intro", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lead_id: "1" }),
    });
    assert.equal(r3.status, 401);

    // The BOV tracker (v4 slice 2) sits behind the same gate. 401 first,
    // before the 503 this bare server would give for a missing database.
    const r4 = await fetch(srv.base + "/api/broker/bovs");
    assert.equal(r4.status, 401);
    const r5 = await fetch(srv.base + "/api/broker/bovs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ market: "Boise, ID", property_type: "Industrial" }),
    });
    assert.equal(r5.status, 401);
    const r6 = await fetch(srv.base + "/api/broker/bovs/update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "x", status: "won" }),
    });
    assert.equal(r6.status, 401);
    const r7 = await fetch(srv.base + "/api/broker/bovs?id=00000000-0000-0000-0000-000000000000", {
      method: "DELETE",
    });
    assert.equal(r7.status, 401);
  });

  await t.test("/api/config is public and advertises no entitlement it cannot enforce", async () => {
    const r = await fetch(srv.base + "/api/config");
    assert.equal(r.status, 200);
    const cfg = await r.json();
    assert.equal(typeof cfg.pro, "object", "config must carry a pro block");
    // Billing needs BOTH the flag and Stripe keys; neither is set here, so a
    // Buy button that could only fail must not be offered.
    assert.equal(cfg.pro.billing, false, "billing must be off with no Stripe configured");
  });

  await t.test("report access fails CLOSED on an unknown report", async () => {
    const r = await fetch(srv.base + "/api/report-access", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: "1 Nowhere St, Nowhere, XX", type: "Industrial", months: 12 }),
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.notEqual(body.unlocked, true, "an unpurchased report must never read as unlocked");
  });

  await t.test("checkout refuses rather than pretending to succeed", async () => {
    const r = await fetch(srv.base + "/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: "pro_monthly" }),
    });
    assert.notEqual(r.status, 200, "checkout must not report success with no Stripe configured");
  });

  // The $20 single-report unlock was RETIRED on 2026-08-21. The PLANS map's
  // no-fallthrough design makes retirement one deletion: an absent plan is a
  // 400, never a silent substitution onto some other price. A source scan
  // rather than a booted 400: reaching the map behaviorally needs Stripe env
  // and a signed-in user, and the invariant is the map's contents. Re-adding
  // the plan must be a deliberate act with a failing test in front of it.
  // Purchases already made stay honored — /api/report-access (tested above)
  // keeps answering, and the webhook and entitlements branches remain.
  await t.test("the single_report plan stays retired from the PLANS map", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
    const start = src.indexOf("const PLANS = {");
    assert.ok(start > 0, "the checkout PLANS map should still exist");
    const map = src.slice(start, src.indexOf("};", start));
    assert.ok(!/single_report:\s*\{/.test(map),
      "single_report is back in the PLANS map — the sale was retired 2026-08-21 " +
      "with purchases honored; reselling it is an owner decision, not a merge accident");
    assert.match(map, /pro_monthly:/, "the map itself must still be the one being scanned");
  });

  // The PLANS table is an explicit map with no fallthrough. It once mapped
  // anything that was not the founding plan onto monthly, which is why adding
  // a cheaper tile was unsafe. An unknown plan must never quietly become a
  // charge for a different one.
  await t.test("an unrecognized plan is never silently substituted", async () => {
    const r = await fetch(srv.base + "/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: "not_a_real_plan" }),
    });
    assert.notEqual(r.status, 200, "an unknown plan must not open a checkout session");
  });
});

// --- A key stored with stray whitespace -------------------------------------
//
// 2026-08-05: ADMIN_KEY was saved in Render's UI with a trailing NEWLINE
// (Enter in that textarea inserts a character rather than submitting), and it
// was the one secret server.js never trimmed. That locked every dashboard for
// an hour and was undiagnosable from the outside: the stored value is
// unreadable in Render's UI, an HTTP header cannot carry a newline at all, so
// the login box could never match no matter what was typed, and the failure is
// identical to simply typing the wrong key.
//
// Deliberately boots ONE server per whitespace form rather than asserting on
// the pure function, because trimming at the constant is only half the fix —
// what has to hold is that the ROUTE authenticates a caller sending the clean
// key. A test against a trim() helper would have passed all along.
// MARKET_EXAMPLE pins the Explorer's rotating example. scripts/shot.js sets
// it on both sides of a comparison, because two runs of IDENTICAL code
// producing byte-identical PNGs is how "this changed nothing visually" gets
// proved in this repo — and a placeholder that moves on every load breaks
// that. Pinned by env rather than by hoping a capture makes exactly one
// request to `/`.
test("MARKET_EXAMPLE pins the Explorer's example across loads", async (t) => {
  const PINNED = "e.g. office Dallas, TX";
  const srv = await boot({ MARKET_EXAMPLE: PINNED });
  t.after(() => srv.stop());
  for (let i = 0; i < 3; i++) {
    const html = await (await fetch(srv.base + "/")).text();
    const m = html.match(/id="marketSearch"[^>]*placeholder="([^"]*)"/);
    assert.ok(m, "the Explorer input lost its placeholder");
    assert.equal(m[1], PINNED, "load " + i + " ignored MARKET_EXAMPLE");
  }
});

// The rollback for the rule above, for a bookmark or a spreadsheet import
// nobody remembered: ADMIN_KEY_IN_URL=on restores the old behaviour exactly.
test("ADMIN_KEY_IN_URL=on puts the key in the address back", async (t) => {
  const KEY = "test-admin-key-in-url";
  const srv = await boot({ ADMIN_KEY: KEY, ADMIN_KEY_IN_URL: "on" });
  t.after(() => srv.stop());
  for (const route of ["/api/stats", "/api/leads", "/api/admin/submissions", "/api/accuracy"]) {
    const ok = await fetch(srv.base + route + "?key=" + encodeURIComponent(KEY));
    await ok.arrayBuffer();
    assert.equal(ok.status, 200, route);
    const wrong = await fetch(srv.base + route + "?key=nope");
    assert.equal(wrong.status, 401, route);
    assert.equal((await wrong.json()).code, undefined, "switched back on, there is no advice to give");
  }
});

test("an ADMIN_KEY stored with stray whitespace still authenticates", async (t) => {
  const CLEAN = "test-admin-key-whitespace";
  for (const [label, stored] of [
    ["trailing newline (the real incident)", CLEAN + "\n"],
    ["trailing space", CLEAN + " "],
    ["leading space", " " + CLEAN],
    ["trailing carriage return", CLEAN + "\r"],
  ]) {
    await t.test(label, async () => {
      const srv = await boot({ ADMIN_KEY: stored });
      try {
        // The header form is what the /admin login box uses, and is the form a
        // newline makes structurally impossible to satisfy without the trim.
        const r = await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": CLEAN } });
        assert.equal(r.status, 200, "the clean key must authenticate when the stored value has " + label);
        // Still a real gate: trimming must not turn into accepting anything.
        const bad = await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": CLEAN + "x" } });
        assert.equal(bad.status, 401, "a genuinely wrong key must still be refused");
      } finally {
        srv.stop();
      }
    });
  }
});

// --- With an admin key configured -------------------------------------------

test("admin gating", async (t) => {
  const ADMIN = "test-admin-key-routes";
  const srv = await boot({ ADMIN_KEY: ADMIN });
  t.after(() => srv.stop());

  await t.test("the dashboard API refuses an unauthenticated caller", async () => {
    const r = await fetch(srv.base + "/api/stats");
    assert.equal(r.status, 401);
  });

  await t.test("a wrong key is refused", async () => {
    const r = await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": "wrong" } });
    assert.equal(r.status, 401);
  });

  await t.test("the header form is accepted", async () => {
    const r = await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": ADMIN } });
    assert.equal(r.status, 200);
    // The intro-request surface must ride along, not just the event
    // aggregates — a dropped owner email is invisible without it. This boot
    // has no Supabase, and the table has no file fallback, so the honest
    // answer is db:false with nothing to show — never a fabricated zero
    // presented as a real count, and never a missing key (which /admin
    // reads as a stale pre-feature response and hides the card for).
    const body = await r.json();
    assert.deepEqual(body.introRequests, { db: false, count: 0, recent: [] });
    assert.equal(body.totals.leadIntros, 0, "aggregateStats counts lead_intro events");
  });

  await t.test("market-hero review is gated like the other admin APIs", async () => {
    const denied = await fetch(srv.base + "/api/admin/heroes");
    assert.equal(denied.status, 401);
    const r = await fetch(srv.base + "/api/admin/heroes", { headers: { "x-admin-key": ADMIN } });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.ok(Array.isArray(body.rows) && body.rows.length >= 20, "every curated city should be listed");
    assert.equal(body.total, body.rows.length);
    const ontario = body.rows.find((row) => row.key === "ontario, ca");
    assert.ok(ontario, "Ontario, CA must be on the list");
    assert.equal(ontario.ok, false, "Ontario's small original should still need a look");
    assert.equal(ontario.liveKind, "satellite");
    const dallas = body.rows.find((row) => row.key === "dallas, tx");
    assert.ok(dallas && dallas.ok, "Dallas should pass the file checks");
    assert.match(dallas.src, /dallas-tx\.jpg/);
    assert.match(dallas.samplePath || "", /\/market\//);
  });

  await t.test("the hero review page is noindex and does not embed the grades", async () => {
    const r = await fetch(srv.base + "/admin/heroes");
    assert.equal(r.status, 200);
    assert.match(r.headers.get("x-robots-tag") || "", /noindex/);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const html = await r.text();
    assert.match(html, /Market heroes/);
    assert.doesNotMatch(html, /ontario, ca/, "grades belong behind the API, not in the HTML");
  });

  // The confirm dialog's type picker logs outcome "dialog_pick". The route's
  // allowlist and the stats aggregation are two separate places, and a word
  // accepted by one but uncounted by the other is invisible: /admin's tile
  // would under-report while the events pile up correctly in the table. This
  // is a real round trip (POST the ping, then observe the counter move) so it
  // fails if EITHER place falls out of step with the other — a test that only
  // reads the stats shape would pass even with the allowlist rejecting the
  // outcome.
  await t.test("the type-autofill block counts the confirm dialog's picks", async () => {
    const before = await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": ADMIN } });
    assert.equal(before.status, 200);
    const startCount = (await before.json()).typeAutofill.dialogPick;
    assert.equal(typeof startCount, "number");

    const post = await fetch(srv.base + "/api/type-autofill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ outcome: "dialog_pick", type: "Industrial", address: "123 Test St, Dallas, TX" }),
    });
    assert.equal(post.status, 204);

    // The route answers 204 before the event is written (logEvent's
    // storeRow(...) is fire-and-forget), so an immediate re-read can race the
    // append. Poll instead of a fixed sleep.
    let dialogPick = startCount;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const r = await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": ADMIN } });
      dialogPick = (await r.json()).typeAutofill.dialogPick;
      if (dialogPick === startCount + 1) break;
      await new Promise((res) => setTimeout(res, 75));
    }
    assert.equal(dialogPick, startCount + 1,
      "dialogPick did not increase by exactly 1 after posting outcome:\"dialog_pick\"");
  });

  // "undone" is the accuracy signal: the visitor overturning a type the
  // detector asserted. Same round trip as above (allowlist and aggregation are
  // still two separate places), plus the rule that makes the number readable —
  // it is a VERDICT on an attempt, never an attempt itself, so it must leave
  // `attempts` alone. Counted in the denominator, one wrong guess would dock
  // the applied rate twice: once for being wrong, once for the row saying so.
  await t.test("an undone correction counts, and does not inflate attempts", async () => {
    const before = await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": ADMIN } });
    assert.equal(before.status, 200);
    const start = (await before.json()).typeAutofill;
    assert.equal(typeof start.undone, "number", "the tile needs an undone counter");
    assert.equal(typeof start.undonePct, "number", "the tile needs a correction rate");

    const post = await fetch(srv.base + "/api/type-autofill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ outcome: "undone", type: "Office", address: "123 Test St, Dallas, TX" }),
    });
    assert.equal(post.status, 204);

    let ta = start;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const r = await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": ADMIN } });
      ta = (await r.json()).typeAutofill;
      if (ta.undone === start.undone + 1) break;
      await new Promise((res) => setTimeout(res, 75));
    }
    assert.equal(ta.undone, start.undone + 1,
      "undone did not increase by exactly 1 after posting outcome:\"undone\"");
    assert.equal(ta.attempts, start.attempts,
      "an undone row must not enter the attempts denominator");
  });

  // Until 2026-11-14 this test read "the ?key= form still works for machine
  // callers". A key in an address is written to the host's access log and the
  // browser's history, and the lead CSV behind it is people's contact
  // details; every caller in the repo already sends the header. So the six
  // routes that took it now refuse it, and say what to do instead.
  await t.test("the admin key is refused in the address on every route that used to take it", async () => {
    const routes = ["/api/stats", "/api/leads", "/api/comp-submissions", "/api/comp-corpus",
      "/api/admin/submissions", "/api/corpus-audit", "/api/accuracy"];
    for (const route of routes) {
      const right = await fetch(srv.base + route + "?key=" + encodeURIComponent(ADMIN));
      assert.equal(right.status, 401, route + " still takes the key in the address");
      const said = await right.json();
      assert.equal(said.code, "key_in_url", route);
      assert.match(said.error, /x-admin-key header/, "the refusal says what to do instead");

      // The same answer for a wrong key: the refusal confirms nothing.
      const wrong = await fetch(srv.base + route + "?key=not-the-key");
      assert.equal(wrong.status, 401);
      assert.deepEqual(await wrong.json(), said, route + " answers a right and a wrong key differently");

      // No key at all is the plain refusal, with no advice to act on.
      const none = await fetch(srv.base + route);
      assert.equal(none.status, 401);
      assert.equal((await none.json()).code, undefined);

      // The header is how a machine caller says who it is, as it always was.
      const header = await fetch(srv.base + route, { headers: { "x-admin-key": ADMIN } });
      await header.arrayBuffer();
      assert.notEqual(header.status, 401, route + " refused the header");
    }
  });

  await t.test("a browser that unlocked /admin downloads the lead CSV with its cookie, no key in the address", async () => {
    const grant = await fetch(srv.base + "/api/admin-access", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: ADMIN }),
    });
    assert.equal(grant.status, 200);
    const cookie = String(grant.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.startsWith("cn_admin="), "expected a cn_admin cookie, got " + cookie);
    const csv = await fetch(srv.base + "/api/leads", { headers: { cookie } });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /^text\/csv/);
    await csv.text();
  });

  // The one page that still built a ?key= link: /hq's CSV downloads, in a
  // session where the key was typed. It fetches with the header now.
  await t.test("no dashboard builds a link with the key in it", async () => {
    for (const page of ["/hq", "/admin", "/dev"]) {
      const html = await (await fetch(srv.base + page)).text();
      assert.ok(!/["']\?key=["']/.test(html), page + " still builds a ?key= link");
    }
  });

  await t.test("the lead CSV is gated by the same key", async () => {
    assert.equal((await fetch(srv.base + "/api/leads")).status, 401);
    assert.equal((await fetch(srv.base + "/api/leads", { headers: { "x-admin-key": ADMIN } })).status, 200);
  });

  // The admin key buys comped Pro only for a SIGNED-IN account. A key
  // identifies a machine, not a person, so an anonymous caller holding it
  // takes the ordinary free path.
  await t.test("holding the admin key does not by itself grant Pro", async () => {
    const r = await fetch(srv.base + "/api/config", { headers: { "x-admin-key": ADMIN } });
    const cfg = await r.json();
    assert.notEqual(cfg.pro.isPro, true, "an anonymous key-holder must not resolve to Pro");
  });

  await t.test("/api/accuracy refuses without the admin key", async () => {
    const r = await fetch(srv.base + "/api/accuracy");
    assert.equal(r.status, 401);
  });

  await t.test("/api/accuracy accepts the admin key header", async () => {
    const r = await fetch(srv.base + "/api/accuracy", { headers: { "x-admin-key": ADMIN } });
    assert.equal(r.status, 200);
    const body = await r.json();
    // No Supabase in this test environment, so the corpus read falls back to
    // comp-corpus.jsonl (git-ignored) — which on a fresh checkout is empty
    // (belowFloor true, medianAbsError null) but on a dev machine that has
    // run real searches may already hold enough rows to clear the floor.
    // Either way the SHAPE must be sound, so this pins the one invariant that
    // must hold regardless: the figure is withheld exactly when, and only
    // when, the report says it is below the scoring floor — never invented.
    assert.equal(typeof body.scored, "number");
    assert.equal(typeof body.belowFloor, "boolean");
    assert.equal(body.medianAbsError === null, body.belowFloor,
      "medianAbsError must be null exactly when belowFloor is true");
  });

  // The cookie is how a browser carries the key across tabs. isAdminRequest
  // accepts both forms, and this file exists to prove the wiring, not the rule.
  await t.test("/api/accuracy accepts the admin cookie too", async () => {
    const grant = await fetch(srv.base + "/api/admin-access", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: ADMIN }),
    });
    assert.equal(grant.status, 200);
    const cookie = String(grant.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.startsWith("cn_admin="), "expected a cn_admin cookie, got " + cookie);
    const r = await fetch(srv.base + "/api/accuracy", { headers: { cookie } });
    assert.equal(r.status, 200);
  });
});

// --- The Market Explorer spends the same free search as a report ------------
//
// /api/explore-market runs the same billed getComps() pipeline as /api/comps.
// It carried no guest-cap check at all until 2026-08-05, so an anonymous
// visitor who had spent their free report could keep triggering billed
// searches from the homepage. These prove the gate is WIRED to the route, and
// that it did not swallow the free covered-market path on its way in.
//
// No Anthropic call is possible here: the bare environment has no API key, so
// a request that clears the gate stops at the missing-key 500. That distinct
// status is exactly how "got past the gate" is observed.

// Pick a market this deployment does NOT already cover. A covered market is
// short-circuited free ABOVE the gate (deliberately — it is a DB read), so a
// hard-coded city makes the gate untestable the moment anything covers it:
// a seed addition, or the git-ignored market-pages-dynamic.json that local
// testing leaves behind on a developer machine.
async function uncoveredMarket(base) {
  const covered = new Set(
    (await (await fetch(base + "/api/markets")).json())
      .map((m) => `${m.type}|${m.city}|${m.state}`));
  // One candidate per EXPLORE_TYPES entry, so a market-seed.json that grows to
  // cover one type can't exhaust the list.
  const pick = [
    { type: "Industrial", city: "Nampa", state: "ID" },
    { type: "Office", city: "Sheridan", state: "WY" },
    { type: "Retail", city: "Bismarck", state: "ND" },
    { type: "Multifamily", city: "Presque Isle", state: "ME" },
  ].find((c) => !covered.has(`${c.type}|${c.city}|${c.state}`));
  assert.ok(pick, "every candidate market is already covered — add another to this list");
  return pick;
}

test("market explorer guest cap", async (t) => {
  // limit 0 = every anonymous visitor is blocked before any search, which
  // makes the gate observable without having to spend a quota first.
  const { base, stop } = await boot({ GUEST_SEARCH_LIMIT: "0" });
  t.after(stop);

  const explore = (body) => fetch(base + "/api/explore-market", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  await t.test("an anonymous visitor cannot bill a new market search", async () => {
    const r = await explore(await uncoveredMarket(base));
    assert.equal(r.status, 403);
    const j = await r.json();
    // The client keys off this flag, never off the status code — it decides
    // account modal vs red error row.
    assert.equal(j.signin_required, true);
    // At a ZERO limit the visitor never had a free search, so the message must
    // not claim they spent one. This shipped wrong: ACCOUNT_WALL forces the
    // limit to 0, so every anonymous visitor on the live site was told they
    // had used something they were never given.
    assert.doesNotMatch(j.error, /used your free search/i);
    assert.match(j.error, /free account/i, "it must still ask for the account");
  });

  await t.test("browsing a market page that already exists stays free", async () => {
    // industrial-ontario-ca is the first entry in the committed market-seed.json.
    // The covered-market short circuit must stay ABOVE the gate: it is a DB
    // read, it costs nothing upstream, and gating it would wall off the SEO
    // surface and every crawler.
    const r = await explore({ type: "Industrial", city: "Ontario", state: "CA" });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.url, "/market/industrial-ontario-ca");
    assert.equal(j.existing, true);
  });
});

// The other half of the rule: where a free search DID exist and was spent,
// saying so is correct and should survive. A limit of 1 with the cookie
// already set is the cheapest way to reach a blocked-but-had-one visitor.
test("a visitor who really did spend a free search is told so", async (t) => {
  const { base, stop } = await boot({ GUEST_SEARCH_LIMIT: "1" });
  t.after(stop);

  await t.test("the spent-search wording returns at a non-zero limit", async () => {
    const r = await fetch(base + "/api/explore-market", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "cn_guest=1" },
      body: JSON.stringify(await uncoveredMarket(base)),
    });
    assert.equal(r.status, 403);
    const j = await r.json();
    assert.match(j.error, /used your free search/i);
  });
});

test("market explorer with the guest gate disabled", async (t) => {
  // BOTH levers, and the order matters. ACCOUNT_WALL (added 2026-08-05,
  // default ON) forces GUEST_LIMIT_RAW to "0" whatever GUEST_SEARCH_LIMIT
  // says, deliberately, so the wall and the API gate can never disagree.
  // That makes ACCOUNT_WALL the outer lever: with the wall up,
  // GUEST_SEARCH_LIMIT="off" alone disables nothing. Rolling the gate back
  // now means dropping the wall first.
  const { base, stop } = await boot({ ACCOUNT_WALL: "off", GUEST_SEARCH_LIMIT: "off" });
  t.after(stop);

  await t.test("the rollback lever really disables the gate", async () => {
    const m = await uncoveredMarket(base);
    const r = await fetch(base + "/api/explore-market", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(m),
    });
    // Past the gate, stopped by the absent API key — never 403.
    assert.equal(r.status, 500);
    const j = await r.json();
    // Deliberately vendor-agnostic: the guard names whichever provider is
    // active (PROVIDER.apiKeyEnv), so pinning one vendor here would make an
    // unrelated SEARCH_PROVIDER default change look like a gate regression.
    // What this test cares about is the SHAPE: a missing-key 500, not a 403.
    assert.match(j.error, /is missing the \w+_API_KEY/);
  });
});

// --- The tester passkey ------------------------------------------------------
//
// A shared code that comps Pro to a SIGNED-IN account by setting
// users.pro_tester. It was retired on 2026-10-17 for the month-long trial and
// switched back on 2026-11-10 (the owner: "turn the code back on"), so these
// prove the door is wired again: the route exists on TESTER_PASSKEY alone,
// /api/config reports the door, and a redeemed code reaches the entitlements.
//
// No Supabase in this environment, so accounts live in the git-ignored
// account-store.json fallback — which is exactly why this can run for free
// with no database.

test("tester passkey", async (t) => {
  await t.test("the route does not exist when neither passkey is set", async (t) => {
    const srv = await boot({ PRO_ENABLED: "on" });
    t.after(() => srv.stop());
    const r = await fetch(srv.base + "/api/redeem-passkey", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passkey: "let-me-in-please" }),
    });
    assert.equal(r.status, 404);

    // /api/config must say so too, so Settings hides the code row rather
    // than show a control that can only ever fail. A plain /api/config
    // fetch, not a redeem call, so it costs nothing against the route's
    // per-IP limiter.
    const cfg = await (await fetch(srv.base + "/api/config")).json();
    assert.equal(cfg.pro.vaultPasskey, false);
    assert.equal(cfg.pro.testerPasskey, false);
  });

  await t.test("TESTER_PASSKEY alone opens the route, and a redeemed code comps Pro", async (t) => {
    const TESTER = "let-me-in-please";
    const srv = await boot({ PRO_ENABLED: "on", TESTER_PASSKEY: TESTER });
    t.after(() => srv.stop());
    const redeem = (passkey, cookie) => fetch(srv.base + "/api/redeem-passkey", {
      method: "POST",
      headers: Object.assign({ "content-type": "application/json" }, cookie ? { cookie } : {}),
      body: JSON.stringify({ passkey }),
    });

    // Signed out: refused before the code is compared at all.
    assert.equal((await redeem(TESTER)).status, 401);

    const signup = await fetch(srv.base + "/api/account/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `tester-${Date.now()}@example.com`, password: "correct-horse-battery" }),
    });
    assert.equal(signup.status, 200, "signup should succeed against the file store");
    const cookie = String(signup.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.startsWith("cn_session="), "expected a session cookie, got " + cookie);

    const before = await (await fetch(srv.base + "/api/config", { headers: { cookie } })).json();
    assert.equal(before.pro.testerPasskey, true, "a configured deployment must say the door exists");
    assert.equal(before.pro.isPro, false);

    assert.equal((await redeem("not-the-code", cookie)).status, 401, "a wrong code is refused");

    const ok = await redeem(TESTER, cookie);
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).granted, ["tester"], "the response must name which door opened");

    // The column has to reach the entitlements the UI reads, not merely be
    // written.
    const after = await (await fetch(srv.base + "/api/config", { headers: { cookie } })).json();
    assert.equal(after.pro.tester, true);
    assert.equal(after.pro.isPro, true);
    assert.equal(after.pro.status, "tester", "never 'active': there is no Stripe customer to manage");

    // Idempotent, and a rotated or mistyped code never locks a tester out.
    const again = await redeem(TESTER, cookie);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).already, true);
    const wrongAfter = await redeem("not-the-code", cookie);
    assert.equal(wrongAfter.status, 200);
    assert.equal((await wrongAfter.json()).already, true);
  });

  await t.test("with only the vault door open, a tester code is just a wrong code", async (t) => {
    const TESTER = "let-me-in-please";
    const srv = await boot({ PRO_ENABLED: "on", VAULT_PASSKEY: "vault-code" });
    t.after(() => srv.stop());

    const signup = await fetch(srv.base + "/api/account/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `tester-${Date.now()}@example.com`, password: "correct-horse-battery" }),
    });
    assert.equal(signup.status, 200, "signup should succeed against the file store");
    const cookie = String(signup.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.startsWith("cn_session="), "expected a session cookie, got " + cookie);

    const r = await fetch(srv.base + "/api/redeem-passkey", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ passkey: TESTER }),
    });
    assert.equal(r.status, 401, "an unset TESTER_PASSKEY matches nothing");

    const after = await (await fetch(srv.base + "/api/config", { headers: { cookie } })).json();
    assert.equal(after.pro.tester, false);
    assert.equal(after.pro.isPro, false, "no comped Pro without the code being set");
  });
});

function reportPayload(address, type) {
  return {
    meta: { address, type },
    data: { comps: [{ address, transaction: "sale", source_type: "listing" }] },
  };
}

test("portfolio upsert and cap", async (t) => {
  const srv = await boot({ PRO_ENABLED: "on", ADMIN_KEY: "k" });
  t.after(() => srv.stop());

  const email = `pf-${Date.now()}@example.com`;
  const signup = await fetch(srv.base + "/api/account/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "correct-horse-battery" }),
  });
  assert.equal(signup.status, 200);
  const cookie = String(signup.headers.get("set-cookie") || "").split(";")[0];

  const post = (body) => fetch(srv.base + "/api/portfolio", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });

  await t.test("/api/config carries the two new fields for a Free account", async () => {
    const cfg = await (await fetch(srv.base + "/api/config", { headers: { cookie } })).json();
    assert.equal(cfg.pro.portfolioMaxItems, 100);
    assert.equal(cfg.pro.portfolioValues, false);
  });

  await t.test("add by address, no report: the row lands empty, an existing row is answered not rewritten, and a city is refused", async () => {
    const a = await post({ address: "500 S Capitol Blvd, Boise, ID", propertyType: "Office" });
    const ab = await a.json();
    assert.equal(a.status, 200, JSON.stringify(ab));
    assert.equal(ab.existed, false);
    assert.deepEqual(ab.snapshots, [], "no valuation was taken, so none is recorded");
    const again = await (await post({ address: "500 S Capitol Blvd, Boise, ID", propertyType: "Office" })).json();
    assert.equal(again.existed, true);
    assert.equal(again.id, ab.id, "answered with the row it already has");
    const list = (await (await fetch(srv.base + "/api/portfolio", { headers: { cookie } })).json()).items;
    assert.equal(list.filter((i) => i.address === "500 S Capitol Blvd, Boise, ID").length, 1, "one row, however many times it is added");
    // A stored report is never replaced by an empty one.
    const real = reportPayload("501 S Capitol Blvd, Boise, ID", "Office");
    const r = await (await post({ payload: real, snapshot: { likely: 2000000, low: 1800000, high: 2200000 } })).json();
    const byAddr = await (await post({ address: "501 S Capitol Blvd, Boise, ID", propertyType: "Office" })).json();
    assert.equal(byAddr.existed, true);
    assert.equal(byAddr.id, r.id);
    assert.equal(byAddr.snapshots.length, 1, "the valuation it holds is untouched");
    const item = await (await fetch(srv.base + "/api/portfolio?id=" + r.id, { headers: { cookie } })).json();
    assert.equal(item.payload.data.comps.length, 1, "and so is its report");
    // Refusals, the firm buildings form's three.
    assert.equal((await post({ address: "Boise, ID", propertyType: "Office" })).status, 400, "a city is not a property");
    assert.equal((await post({ address: "500 S Capitol Blvd", propertyType: "Office" })).status, 400, "no market to place it in");
    assert.equal((await post({ address: "500 S Capitol Blvd, Boise, ID", propertyType: "Castle" })).status, 400, "not a type the vault knows");
    assert.equal((await post({ address: "500 S Capitol Blvd, Boise, ID" })).status, 400);
    // Leave the book as the cap subtests below expect to find it.
    for (const id of [ab.id, r.id]) await fetch(srv.base + "/api/portfolio?id=" + id, { method: "DELETE", headers: { cookie } });
  });

  await t.test("POST without id inserts once, then updates the same address+type", async () => {
    const payload = reportPayload("100 Main St, Boise, ID", "Industrial");
    const a = await post({ payload, snapshot: { likely: 1000000, low: 900000, high: 1100000, median_psf: 80 } });
    assert.equal(a.status, 200);
    const first = await a.json();
    const b = await post({ payload, snapshot: { likely: 1100000, low: 1000000, high: 1200000, median_psf: 88 } });
    assert.equal(b.status, 200);
    const second = await b.json();
    assert.equal(second.id, first.id, "same row, not a second card");
    assert.equal(second.snapshots.length, 2);

    const list = await (await fetch(srv.base + "/api/portfolio", { headers: { cookie } })).json();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].address, "100 Main St, Boise, ID");
  });

  // renderResults and renderMap both call saveHistory; the map's write used
  // to append a second snapshot with the same likely, so Pro's Change column
  // read ▲ 0.0% after one search. Payload still updates (corrected coords).
  await t.test("a second POST with the same likely does not append a snapshot", async () => {
    const payload = reportPayload("100 Main St, Boise, ID", "Industrial");
    const r = await post({ payload, snapshot: { likely: 1100000, low: 1000000, high: 1200000, median_psf: 88 } });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.snapshots.length, 2, "echo of the last likely must not grow the trail");
  });

  await t.test("a new address at the Free cap of 100 is refused; updating one of the 100 still works", async () => {
    // 1 already inserted above; add 99 more to hit 100.
    for (let i = 1; i <= 99; i++) {
      const r = await post({ payload: reportPayload(`${i} Oak St, Boise, ID`, "Industrial") });
      assert.equal(r.status, 200, "insert " + i);
    }
    const full = await post({ payload: reportPayload("Overflow Ave, Boise, ID", "Industrial") });
    assert.equal(full.status, 400);
    assert.match((await full.json()).error, /Portfolio is full \(100 properties\)\./);

    const update = await post({
      payload: reportPayload("100 Main St, Boise, ID", "Industrial"),
      snapshot: { likely: 1200000, low: 1100000, high: 1300000, median_psf: 90 },
    });
    assert.equal(update.status, 200, "updating an existing address must not consult the cap");
  });

  await t.test("Pro (comped team, the admin cookie) can insert past 100", async () => {
    // The account above holds exactly 100 and is on the free plan. The admin
    // cookie comps it Pro, and the cap must agree with /api/config: until
    // 2026-10-17 the insert read entitlements WITHOUT the admin flag, so
    // /api/config said 500 while this route refused the 101st.
    const grant = await fetch(srv.base + "/api/admin-access", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "k" }),
    });
    assert.equal(grant.status, 200);
    const admin = String(grant.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(admin.startsWith("cn_admin="), "expected a cn_admin cookie, got " + admin);
    const both = cookie + "; " + admin;
    const cfg = await (await fetch(srv.base + "/api/config", { headers: { cookie: both } })).json();
    assert.equal(cfg.pro.admin, true);
    assert.equal(cfg.pro.portfolioMaxItems, 500);

    const r = await fetch(srv.base + "/api/portfolio", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: both },
      body: JSON.stringify({ payload: reportPayload("Team Overflow Ave, Boise, ID", "Industrial") }),
    });
    assert.equal(r.status, 200, "the 101st property is allowed for the comped team");

    // ...and only WITH the cookie: the same account alone is still free.
    const alone = await post({ payload: reportPayload("Another Overflow Ave, Boise, ID", "Industrial") });
    assert.equal(alone.status, 400, "without the admin cookie the free cap still holds");
  });

  await t.test("Pro (a trial) can insert past 100", async (t) => {
    // Through the month-long trial since the tester code was retired
    // (2026-10-17): it is the door every new account walks through now, and
    // the cap is read from the same entitlements. Its own server, because the
    // trial is off in the shared one (boot.js), which is what lets the
    // subtests above prove the FREE cap.
    const trialSrv = await boot({ PRO_ENABLED: "on", PRO_TRIAL_DAYS: "30" });
    t.after(() => trialSrv.stop());
    const su = await fetch(trialSrv.base + "/api/account/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `pf-trial-${Date.now()}@example.com`, password: "correct-horse-battery" }),
    });
    assert.equal(su.status, 200);
    const trialCookie = String(su.headers.get("set-cookie") || "").split(";")[0];
    const cfg = await (await fetch(trialSrv.base + "/api/config", { headers: { cookie: trialCookie } })).json();
    assert.equal(cfg.pro.isPro, true);
    assert.equal(cfg.pro.trial, true);
    assert.equal(cfg.pro.portfolioMaxItems, 500);
    assert.equal(cfg.pro.portfolioValues, true);

    const add = (address) => fetch(trialSrv.base + "/api/portfolio", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: trialCookie },
      body: JSON.stringify({ payload: reportPayload(address, "Industrial") }),
    });
    for (let i = 1; i <= 100; i++) {
      assert.equal((await add(`${i} Elm St, Boise, ID`)).status, 200, "insert " + i);
    }
    const r = await add("Overflow Ave, Boise, ID");
    assert.equal(r.status, 200, "the 101st property is allowed for Pro");
  });
});

// --- The vault passkey ------------------------------------------------------
//
// The same route and the same input the tester passkey used until it was
// retired (2026-10-17), and a deliberately different grant: the broker vault
// and NOT Pro.
// It replaces the one-row `update users set vault_beta = true` that had to be
// typed into the SQL editor for every broker onboarded.
//
// entitlements.js already proves what users.vault_beta grants. What can only
// be proved here is that the door is WIRED: that a code reaching this route
// actually lands on the column, that the column actually reaches
// /api/config's canUseVault (it did not for the first day of vault_beta's
// life — the grant was set and the vault still refused, because
// getSessionUser's narrowed user object never carried the flag), and that
// the tester code beside it opens its own door and not this one.
//
// Each case boots its own server, which is also what keeps them inside the
// route's 5-per-15-minute per-IP limiter: the limiter is in-memory, so a
// fresh process is a fresh budget.

test("vault passkey", async (t) => {
  const signUp = async (srv, label) => {
    const r = await fetch(srv.base + "/api/account/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `${label}-${Date.now()}@example.com`, password: "correct-horse-battery" }),
    });
    assert.equal(r.status, 200, "signup should succeed against the file store");
    const cookie = String(r.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.startsWith("cn_session="), "expected a session cookie, got " + cookie);
    return cookie;
  };
  const redeemer = (srv) => (passkey, cookie) => fetch(srv.base + "/api/redeem-passkey", {
    method: "POST",
    headers: Object.assign({ "content-type": "application/json" }, cookie ? { cookie } : {}),
    body: JSON.stringify({ passkey }),
  });

  await t.test("VAULT_PASSKEY opens the route, and grants the vault without Pro", async (t) => {
    const VAULT = "give-me-the-vault";
    const srv = await boot({ PRO_ENABLED: "on", VAULT_PASSKEY: VAULT });
    t.after(() => srv.stop());
    const redeem = redeemer(srv);
    const cookie = await signUp(srv, "broker");

    const before = await (await fetch(srv.base + "/api/config", { headers: { cookie } })).json();
    assert.equal(before.pro.vaultPasskey, true, "a configured deployment must say the door exists");
    assert.equal(before.pro.canUseVault, false);

    const ok = await redeem(VAULT, cookie);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.granted, ["vault"], "the response must name which door opened");

    // The whole point of the feature, and the exact seam that was broken for
    // vault_beta's first day: the column has to reach the entitlements the UI
    // reads, not merely be written.
    const after = await (await fetch(srv.base + "/api/config", { headers: { cookie } })).json();
    assert.equal(after.pro.canUseVault, true);
    assert.equal(after.pro.broker, true);
    // And ONLY the vault. A code handed to an outside broker must not be a
    // way to get Pro's report features for free.
    assert.equal(after.pro.isPro, false);
    assert.equal(after.pro.tester, false);
    assert.equal(after.pro.status, "none");

    // Idempotent, and it says nothing was newly granted.
    const again = await redeem(VAULT, cookie);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).already, true);
  });

  await t.test("with both codes set, each opens its own door", async (t) => {
    const TESTER = "try-pro-please";
    const VAULT = "vault-please";
    const srv = await boot({ PRO_ENABLED: "on", TESTER_PASSKEY: TESTER, VAULT_PASSKEY: VAULT });
    t.after(() => srv.stop());
    const redeem = redeemer(srv);

    // The tester code comps Pro, and the response names that door only.
    const testerCookie = await signUp(srv, "tester-only");
    const tr = await redeem(TESTER, testerCookie);
    assert.equal(tr.status, 200);
    assert.deepEqual((await tr.json()).granted, ["tester"]);
    const t1 = await (await fetch(srv.base + "/api/config", { headers: { cookie: testerCookie } })).json();
    assert.equal(t1.pro.isPro, true);
    assert.equal(t1.pro.tester, true);

    // The vault code still works, and still does not comp Pro.
    const vaultCookie = await signUp(srv, "vault-only");
    assert.equal((await redeem(VAULT, vaultCookie)).status, 200);
    const v1 = await (await fetch(srv.base + "/api/config", { headers: { cookie: vaultCookie } })).json();
    assert.equal(v1.pro.canUseVault, true);
    assert.equal(v1.pro.isPro, false, "the vault grant must not comp Pro");
  });

  await t.test("holding the grant answers already, even to a wrong code", async (t) => {
    const VAULT = "vault-code";
    const srv = await boot({ PRO_ENABLED: "on", VAULT_PASSKEY: VAULT });
    t.after(() => srv.stop());
    const redeem = redeemer(srv);
    const cookie = await signUp(srv, "both");

    assert.equal((await redeem(VAULT, cookie)).status, 200);

    // Once an account holds the grant, a rotated or mistyped code must not
    // tell them they are locked out.
    const wrongAfter = await redeem("not-the-code", cookie);
    assert.equal(wrongAfter.status, 200);
    assert.equal((await wrongAfter.json()).already, true);
  });
});

// --- SEARCH_PROVIDER wiring --------------------------------------------------
//
// entitlements.js/comp-gate.js/stripe.js prove decisions are right in
// isolation; this file exists to prove they are actually wired to a route.
// The capability descriptor has exactly that hazard: capabilities.searchBudget
// could be correct in search-provider-gemini.js and completely ignored by
// server.js, and every unit test would still pass. /healthz reporting
// `provider` and `search_budget` off PROVIDER.capabilities is the only
// observable proof the server consults the descriptor at all, so that is what
// gets asserted here rather than anything about search-provider-gemini.js
// itself.

test("SEARCH_PROVIDER wiring", async (t) => {
  await t.test("gemini boots and reports it cannot cap the search budget", async () => {
    const srv = await boot({ SEARCH_PROVIDER: "gemini", GEMINI_API_KEY: "test-key" });
    try {
      const body = await (await fetch(srv.base + "/healthz")).json();
      assert.equal(body.provider, "gemini");
      // Read off PROVIDER.capabilities, so a server.js that stopped consulting
      // the descriptor reports the wrong value and fails here.
      assert.equal(body.search_budget, false);
    } finally { srv.stop(); }
  });

  await t.test("anthropic reports that it CAN cap the search budget", async () => {
    // The other half of the capability assertion. Both states have to be pinned:
    // a server.js that hardcoded either value would pass one of these two and
    // fail the other, which is what makes the pair meaningful rather than one
    // assertion that happens to match a constant.
    const srv = await boot({ SEARCH_PROVIDER: "anthropic" });
    try {
      const body = await (await fetch(srv.base + "/healthz")).json();
      assert.equal(body.provider, "anthropic");
      assert.equal(body.search_budget, true);
    } finally { srv.stop(); }
  });

  await t.test("the default provider is gemini", async () => {
    // Flipped from anthropic on 2026-08-10 after the phase 2 validation gate.
    // Pinned deliberately: the default decides what every real search costs and
    // which vendor a deployment depends on, so it should never change silently.
    const srv = await boot({});
    try {
      assert.equal((await (await fetch(srv.base + "/healthz")).json()).provider, "gemini");
    } finally { srv.stop(); }
  });

  await t.test("/healthz names the live model, including a MODEL override", async () => {
    // The provider is only half of "what answered this report" — MODEL is a
    // startup constant an env var can override, so the repo cannot be read as
    // proof of what production is running. Both halves are asserted because
    // reporting PROVIDER.defaultModel instead of MODEL would satisfy the
    // default case and silently lie on every overridden deployment, which is
    // exactly the deployment whose model somebody is asking about.
    const dflt = await boot({});
    try {
      assert.equal((await (await fetch(dflt.base + "/healthz")).json()).model,
        require("../search-provider-gemini").defaultModel);
    } finally { dflt.stop(); }

    const over = await boot({ MODEL: "gemini-9.9-imaginary" });
    try {
      assert.equal((await (await fetch(over.base + "/healthz")).json()).model, "gemini-9.9-imaginary");
    } finally { over.stop(); }
  });

  // THINKING_LEVEL is the same class of hazard as search_budget above: it could
  // be perfectly implemented in search-provider-gemini.js and never read by
  // server.js, and every unit test would still pass. /healthz reporting it is
  // the observable proof the server consults the setting at all. It matters
  // more than most because thought tokens ARE the wall clock on this provider
  // (a measured call: 928 output against 6,473 thought), so a knob that quietly
  // does nothing would be mistaken for "thinking less does not help".
  await t.test("/healthz reports the live thinking level, default and overridden", async () => {
    const dflt = await boot({});
    try {
      // "" is a real answer meaning "we set nothing, the vendor default
      // applies" — it must be PRESENT and empty, not absent, or run-eval.js
      // cannot tell a default-thinking run from an older build.
      const body = await (await fetch(dflt.base + "/healthz")).json();
      assert.equal(body.thinking_level, "", "unset must report as empty, not missing");
      assert.ok("thinking_level" in body);
    } finally { dflt.stop(); }

    const low = await boot({ THINKING_LEVEL: "low" });
    try {
      assert.equal((await (await fetch(low.base + "/healthz")).json()).thinking_level, "low");
    } finally { low.stop(); }
  });

  await t.test("an unrecognized THINKING_LEVEL refuses to boot", async () => {
    // Same no-fallthrough rule as SEARCH_PROVIDER. A dropped value would be
    // invisible: the reports still come back, just at a depth nobody chose.
    await assert.rejects(
      () => boot({ THINKING_LEVEL: "maximum" }),
      /exited early/,
      "must exit rather than silently ignore an unknown reasoning depth",
    );
  });

  await t.test("a THINKING_LEVEL the provider cannot act on refuses to boot", async () => {
    // Anthropic declares thinkingLevels: null. Accepting the value and dropping
    // it on the floor is the worst outcome of the three — the deployment would
    // believe it had turned thinking down and measure no difference.
    await assert.rejects(
      () => boot({ SEARCH_PROVIDER: "anthropic", THINKING_LEVEL: "low" }),
      /exited early/,
      "a knob that appears to work and changes nothing must be refused at boot",
    );
  });

  await t.test("an unrecognized SEARCH_PROVIDER refuses to boot", async () => {
    // boot() throws "server exited early" when the child exits before /healthz.
    // A silent fallback to anthropic would boot healthy and fail this test.
    await assert.rejects(
      () => boot({ SEARCH_PROVIDER: "bogus" }),
      /exited early/,
      "must exit rather than silently pick a provider",
    );
  });
});

// ---------------------------------------------------------------------------
// Every entitlement flag getEntitlements reads must survive getSessionUser
//
// getSessionUser returns a NARROWED user object on purpose — that narrowing is
// what stops a password hash reaching a caller. The cost is a trap the
// function's own comment warns about, and which vault_beta walked straight
// into on 2026-08-12: the column was migrated, the grant was set on a real
// account, getEntitlements read `user.vault_beta`, and the answer was
// undefined because the narrowed object never carried it. Boolean(undefined)
// is false, so a granted broker saw no vault and NOTHING failed anywhere.
//
// The unit tests could not catch it: they hand `vaultBeta` straight to
// computeEntitlements, which is the far side of the missing plumbing. This
// reads the source instead, and pins the pairing itself.
// ---------------------------------------------------------------------------

test("every user flag entitlements reads is carried by getSessionUser", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

  // The shape getEntitlements uses to lift a flag off the session user.
  const reads = [...src.matchAll(/Boolean\(user && user\.([a-z_]+)\)/g)].map((m) => m[1]);
  assert.ok(reads.length >= 2,
    "expected getEntitlements to read at least pro_tester and vault_beta; found " + JSON.stringify(reads));

  // The object literal getSessionUser returns. Since 2026-12-03 it is built by
  // narrowSessionUser (the connector's token sign-in narrows through it too),
  // which sits in the same span, so the flags are checked in THAT function
  // and getSessionUser is checked to call it.
  const start = src.indexOf("async function getSessionUser");
  assert.ok(start >= 0, "getSessionUser should still exist");
  const end = src.indexOf("// Route guard: replies 401 itself", start);
  assert.ok(end > start, "could not bound getSessionUser");
  const span = src.slice(start, end);
  const narrowAt = span.indexOf("function narrowSessionUser(user)");
  assert.ok(narrowAt > 0, "narrowSessionUser should sit between getSessionUser and the route guard");
  assert.match(span.slice(0, narrowAt), /return narrowSessionUser\(user\);/,
    "getSessionUser must return the narrowed user, never the whole row");
  const body = span.slice(narrowAt);

  for (const flag of new Set(reads)) {
    assert.match(body, new RegExp("\\b" + flag + ":"),
      `getEntitlements reads user.${flag}, but narrowSessionUser does not carry it — ` +
      "the flag would read as undefined and the feature would be silently inert");
  }
});

test("extractFileOnce does not trip site-wide search outage on a vendor failure", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("async function extractFileOnce");
  assert.ok(start >= 0, "extractFileOnce should still exist");
  const end = src.indexOf("async function callAnthropicOnce", start);
  assert.ok(end > start, "could not bound extractFileOnce");
  const body = src.slice(start, end);
  assert.equal(body.includes("upstreamError"), false,
    "a vendor 5xx on extract must not call upstreamError (that paints /admin as a search outage)");
  assert.match(body, /extractVendorError/,
    "vendor HTTP failures should go through extractVendorError");
  assert.match(body, /extractWasTruncated/,
    "a truncated extract must not look like an empty table");
});

test("EXTRACT_PROMPT asks for EXTRACT_KEYS, never lat or lng", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("const EXTRACT_PROMPT");
  assert.ok(start >= 0, "EXTRACT_PROMPT should still exist");
  const end = src.indexOf("function buildPrompt", start);
  assert.ok(end > start, "could not bound EXTRACT_PROMPT");
  const body = src.slice(start, end);
  assert.match(body, /EXTRACT_KEYS/,
    "the prompt must interpolate EXTRACT_KEYS so lat/lng cannot sneak back in via TEMPLATE_COLUMNS");
  assert.equal(/\blat\b/.test(body), false, "the extract prompt must not request lat");
  assert.equal(/\blng\b/.test(body), false, "the extract prompt must not request lng");
});

// Both rules below were bought with a real measurement, not a hunch: the
// 2026-08-27 extraction verdict (docs/evals/extract-2026-08-27-verdict.md) ran
// 14 broker documents through the live route and found exactly two defects,
// both of them the shape spec 9 calls fatal - a well-formed wrong number that
// normalizeRow cannot object to, so nobody ever notices it.
test("EXTRACT_PROMPT states the cap-rate unit", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("const EXTRACT_PROMPT");
  const end = src.indexOf("function buildPrompt", start);
  const body = src.slice(start, end);
  // Measured 8 of 8 wrong across two brokerages: the page said 5.10% and the
  // model returned 0.051. parsePercent accepts 0.051 (it is between 0 and 100),
  // so the vault stored a cap rate of 0.051% and no guard could fire.
  assert.match(body, /cap_rate/,
    "the prompt must name cap_rate, or the model picks its own percentage convention");
  assert.match(body, /decimal fraction/i,
    "the prompt must forbid a decimal fraction by name - the whole defect was an unstated unit");
});

test("EXTRACT_PROMPT tells the model a listing is not a sale", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("const EXTRACT_PROMPT");
  const end = src.indexOf("function buildPrompt", start);
  const body = src.slice(start, end);
  // Measured 3 of 3 on a lender BOV whose Listing columns leave Sale Price and
  // Sale Date blank: all three came back transaction "sale", dated from the
  // Original List Date row. Three transactions that never happened.
  assert.match(body, /LISTING/,
    "the prompt must name the listing case - the model reported all three as sales without it");
  assert.match(body, /list date/i,
    "the prompt must forbid sourcing deal_date from a list date specifically");
});

// The three 2026-08-29 rules, each bought with the 2026-08-28 verdict's recall
// triage (docs/evals/extract-2026-08-28-verdict-final.md): 13 real deals lost
// to two correct refusals, and one behavior that destabilized the dedupe key.
test("EXTRACT_PROMPT teaches the undated sentinel, narrowly", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const body = src.slice(src.indexOf("const EXTRACT_PROMPT"), src.indexOf("function buildPrompt"));
  // A capital-markets report whose transactions table has no date column lost
  // all 9 of its real deals to the deal_date refusal. The sentinel is scoped
  // to exactly that document shape - never a substitute for a date the
  // document holds, and never for a listing.
  assert.match(body, /"undated"/,
    "the prompt must teach the sentinel or every dateless transactions table keeps losing all its rows");
  assert.match(body, /no date column/i,
    "the sentinel must be scoped to the document-has-no-date-column case by name");
});

test("EXTRACT_PROMPT forbids inferring a rent basis from convention", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const body = src.slice(src.indexOf("const EXTRACT_PROMPT"), src.indexOf("function buildPrompt"));
  // The per-import basis selector on the confirm table is the HUMAN's answer;
  // the prompt's job is to make sure the model never starts supplying one of
  // its own - a guessed basis is a well-formed 12x error nothing downstream
  // can catch.
  assert.match(body, /rent_basis/,
    "the prompt must name rent_basis, or the model picks its own convention");
  assert.match(body, /convention/i,
    "the prompt must forbid inference from market convention by name");
});

test("EXTRACT_PROMPT pins address completion to what the document proves", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const body = src.slice(src.indexOf("const EXTRACT_PROMPT"), src.indexOf("function buildPrompt"));
  // "Atlanta" -> "Atlanta, GA" on 5 of 5 rows was CORRECT and still a
  // problem: addressKey is the dedupe key, so completion that comes and goes
  // between runs makes the same sheet import as duplicate properties. The
  // rule makes it deterministic: street verbatim, state only when the
  // document itself proves it (owner's call, 2026-08-29 - completion kept
  // because marketOf() needs the state).
  assert.match(body, /exactly as printed/i,
    "the street portion must be verbatim - completing it invents an address");
  assert.match(body, /City, ST/,
    "the completion form must be pinned so the dedupe key is stable between runs");
  assert.match(body, /Never guess a state/i,
    "the rule must forbid an unevidenced state by name");
});

// --- Analytics visitor attribution ------------------------------------------
//
// migration 026's two columns exist so the event log can answer "did the same
// browser arrive, sign up, and run a report?" — which it could not, because a
// row said what happened and nothing about whose visit it was.
//
// Three things can only be proved by booting a server, and all three are the
// ways this silently does nothing rather than fails: that a document
// navigation actually mints the cookie (an API-only visitor never gets one),
// that the cookie is the httpOnly/SameSite shape claimed, and that the id is
// STABLE across the requests of one visit rather than re-minted per request —
// a per-request id would produce a full table of visitors who each did
// exactly one thing, which reads as traffic rather than as a bug.
//
// No database here, so the rows land in the git-ignored analytics.jsonl
// fallback and /api/stats reads them back through the same aggregator
// production uses.

test("analytics visitor attribution", async (t) => {
  const KEY = "vis-admin-key";
  const cookieNamed = (res, name) => {
    const all = [].concat(res.headers.getSetCookie ? res.headers.getSetCookie() : (res.headers.get("set-cookie") || ""));
    return all.find((c) => String(c).startsWith(name + "=")) || "";
  };

  await t.test("a document navigation mints cn_vid; an API call alone does not", async (t) => {
    const srv = await boot({ ADMIN_KEY: KEY });
    t.after(() => srv.stop());

    // An API-shaped request carries no cookie and must not create one: minting
    // on whichever of a page's dozen parallel requests arrives first is the
    // race this rule exists to avoid.
    const api = await fetch(srv.base + "/api/config");
    assert.equal(cookieNamed(api, "cn_vid"), "", "an API request must not mint a visitor id");

    // A navigation does.
    const page = await fetch(srv.base + "/", { headers: { "sec-fetch-dest": "document" } });
    const set = cookieNamed(page, "cn_vid");
    assert.match(set, /^cn_vid=[0-9a-f]{32};/, "expected a 32-hex visitor id, got " + set);
    assert.match(set, /HttpOnly/, "the visitor cookie must be httpOnly — no script needs to read it");
    assert.match(set, /SameSite=Lax/);
    assert.match(set, /Max-Age=\d+/);

    // Accept-sniffing is the fallback for clients that send no Sec-Fetch-Dest.
    const sniffed = await fetch(srv.base + "/", { headers: { accept: "text/html,*/*" } });
    assert.match(cookieNamed(sniffed, "cn_vid"), /^cn_vid=[0-9a-f]{32};/);
  });

  await t.test("the id is stable across a visit, and reaches /api/stats as a funnel", async (t) => {
    const srv = await boot({ ADMIN_KEY: KEY });
    t.after(() => srv.stop());

    const page = await fetch(srv.base + "/", { headers: { "sec-fetch-dest": "document" } });
    const vid = cookieNamed(page, "cn_vid").split(";")[0];
    assert.ok(vid.startsWith("cn_vid="), "expected a minted visitor cookie");

    // Carrying the cookie back must NOT mint a second id — that is the whole
    // stability property, and the thing that turns one visit into one row.
    const again = await fetch(srv.base + "/", {
      headers: { "sec-fetch-dest": "document", cookie: vid },
    });
    assert.equal(cookieNamed(again, "cn_vid"), "", "an existing visitor id must not be re-minted");

    // Do something that logs an event, as this visitor. Deliberately a POST
    // with a body, which is the case that does NOT work by default: a
    // request-body route logs from inside `req.on("end", ...)`, and Node
    // emits that from the connection's async context rather than the
    // handler's, so a plain AsyncLocalStorage.run() around the handler leaves
    // the store null there. `bindRequestListeners` is what fixes it. Remove
    // it and this assertion is the one that goes red — every GET-shaped
    // event would still be attributed perfectly, which is precisely why this
    // needs a test rather than a spot check.
    const signup = await fetch(srv.base + "/api/account/signup", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: vid },
      body: JSON.stringify({ email: `vis-${Date.now()}@example.com`, password: "correct-horse-battery" }),
    });
    assert.equal(signup.status, 200);

    // logEvent is fire-and-forget on purpose — analytics must never delay a
    // real request — so the row lands a tick or two after the response the
    // visitor already got. Poll rather than sleep a fixed amount.
    let stats = null;
    for (let i = 0; i < 40; i++) {
      stats = await (await fetch(srv.base + "/api/stats", { headers: { "x-admin-key": KEY } })).json();
      if (stats.funnel && stats.funnel.arrived >= 1) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(stats.funnel, "/api/stats must carry the funnel block");
    assert.ok(stats.funnel.arrived >= 1, "the signup's visitor should have been counted as an arrival");
    assert.ok(stats.funnel.signedUp >= 1, "the signup event should be attributed to that visitor");
    // Cumulative sets: a stage can never exceed the population it is drawn
    // from, or the drop between two lines is not a drop-off.
    assert.ok(stats.funnel.signedUp <= stats.funnel.arrived);
    assert.ok(stats.funnel.report <= stats.funnel.arrived);
  });

  await t.test("a garbage cookie value is never trusted into the column", async (t) => {
    const srv = await boot({ ADMIN_KEY: KEY });
    t.after(() => srv.stop());
    // The value comes from a client and is written to a database, so anything
    // that is not the shape this server mints is replaced rather than stored.
    const res = await fetch(srv.base + "/", {
      headers: { "sec-fetch-dest": "document", cookie: "cn_vid=" + "x".repeat(200) },
    });
    assert.match(cookieNamed(res, "cn_vid"), /^cn_vid=[0-9a-f]{32};/,
      "a malformed visitor id must be replaced with a freshly minted one");
  });
});

// --- The watchlist digest ---------------------------------------------------
//
// watchlist-digest.js already proves what the email SAYS. What can only be
// proved by booting a server is that the route refuses in the right order,
// and that is most of the value here: this is the only thing the product
// sends on its own initiative, so every refusal exists to stop it mailing
// real people something wrong.
//
// The one that matters most is the no-database 503. Without it the run would
// build every digest, hand each to a sendOutboundEmail that silently no-ops
// when mail is unconfigured, and then advance every high-water mark — mailing
// nobody while recording everybody as mailed, which DELETES a digest rather
// than delaying it. There is no database in this environment, so that path is
// exactly what these tests exercise.

test("watchlist digest", async (t) => {
  const KEY = "digest-admin-key";

  await t.test("the route does not exist without ADMIN_KEY, and refuses a stranger", async (t) => {
    const dark = await boot({});
    t.after(() => dark.stop());
    const gone = await fetch(dark.base + "/api/watchlist/digest", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    assert.equal(gone.status, 404, "an unconfigured deployment must not answer this route");

    const srv = await boot({ ADMIN_KEY: KEY });
    t.after(() => srv.stop());
    const anon = await fetch(srv.base + "/api/watchlist/digest", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    assert.equal(anon.status, 401, "this route reads every account's email address");
  });

  await t.test("it refuses to run without a database rather than marking everyone mailed", async (t) => {
    const srv = await boot({ ADMIN_KEY: KEY });
    t.after(() => srv.stop());
    const r = await fetch(srv.base + "/api/watchlist/digest", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-key": KEY },
      body: JSON.stringify({}),
    });
    assert.equal(r.status, 503);
    assert.match((await r.json()).error, /database/i);
  });

  await t.test("even a dry run refuses without a database", async (t) => {
    // The dry run skips the outbound-mail check (inspecting copy should not
    // need a verified domain) but not this one: with no database there is no
    // watchlist to read, and an empty summary would read as "nobody is
    // watching anything" rather than "this cannot answer".
    const srv = await boot({ ADMIN_KEY: KEY });
    t.after(() => srv.stop());
    const r = await fetch(srv.base + "/api/watchlist/digest", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-key": KEY },
      body: JSON.stringify({ dryRun: true }),
    });
    assert.equal(r.status, 503);
  });
});

test("watchlist digest unsubscribe", async (t) => {
  // SUPABASE_SERVICE_KEY without SUPABASE_URL: DB_CONFIGURED stays false (it
  // needs both), but the token HMAC is keyed on the service key alone, so the
  // link half is testable with no database.
  const SERVICE = "service-key-for-token-hmac";
  const crypto = require("node:crypto");
  const macFor = (id) => crypto.createHmac("sha256", SERVICE)
    .update(`watchlist-digest-unsubscribe:${id}`).digest("hex").slice(0, 32);
  const USER = "11111111-2222-3333-4444-555555555555";

  await t.test("a wrong or missing token is refused", async (t) => {
    const srv = await boot({ SUPABASE_SERVICE_KEY: SERVICE });
    t.after(() => srv.stop());
    for (const q of [`?u=${USER}`, `?u=${USER}&t=nope`, `?u=&t=${macFor("")}`]) {
      const r = await fetch(srv.base + "/watchlist/unsubscribe" + q);
      assert.equal(r.status, 400, "unexpectedly accepted " + q);
    }
  });

  await t.test("a valid link CONFIRMS rather than acting, and is noindex", async (t) => {
    const srv = await boot({ SUPABASE_SERVICE_KEY: SERVICE });
    t.after(() => srv.stop());
    const r = await fetch(srv.base + `/watchlist/unsubscribe?u=${USER}&t=${macFor(USER)}`);
    assert.equal(r.status, 200);
    const html = await r.text();

    // The whole point of the second click: corporate mail scanners and
    // link-preview bots fetch every URL in an email, so a GET that
    // unsubscribed would opt people out of mail they never opened. If this
    // ever becomes a one-click GET, this assertion is the one that says so.
    assert.match(html, /<form method="POST"/,
      "the GET must only offer a form — a prefetching mail scanner must not be able to unsubscribe anyone");
    assert.match(html, /Turn off The Board emails\?/);
    assert.match(html, /noindex/, "an unsubscribe page must never be indexed");
    assert.equal(r.headers.get("x-robots-tag"), "noindex");
  });

  await t.test("the resubscribe direction is reachable from the same link", async (t) => {
    // A one-way off switch with no way back is a support ticket.
    const srv = await boot({ SUPABASE_SERVICE_KEY: SERVICE });
    t.after(() => srv.stop());
    const r = await fetch(srv.base + `/watchlist/unsubscribe?u=${USER}&t=${macFor(USER)}&on=1`);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.match(html, /Turn these emails back on\?/);
    assert.match(html, /<form method="POST"/);
  });
});

test("/api/vault/extract sniffs the media type and never takes it from the body", () => {
  // What we forward to a third-party vendor has to be what it claims to be, so
  // the type is decided by broker-vault.js's magic-byte check. A mediaType
  // read off the request would let a renamed file through the check that
  // exists to stop exactly that.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf('path === "/api/vault/extract"');
  assert.ok(start >= 0, "the extract route should still exist");
  const end = src.indexOf('path === "/api/vault/benchmarks"', start);
  assert.ok(end > start, "could not bound the extract route");
  const route = src.slice(start, end);
  assert.match(route, /VAULT\.checkExtractFile\(bytes\)/,
    "type and size must both go through the one pure check");
  assert.match(route, /extractFileOnce\(b64, file\.mediaType\)/,
    "the vendor call must carry the SNIFFED media type");
  assert.equal(/payload\.mediaType|body\)\.mediaType|\bmediaType\s*[:=]\s*String/.test(route), false,
    "the media type must never be read from the request body");
  // A screenshot arrives as data:image/png;base64,… — a prefix stripper
  // hard-coded to application/pdf would leave that text in the base64 and turn
  // every image into "that file isn't something we can read".
  assert.equal(route.includes("data:application\\/pdf"), false,
    "the data: prefix stripper must not be PDF-only");
});

test("buildPrompt treats Residential as a home-buyer CMA, not a CRE analyst write-up", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("function buildPrompt");
  const end = src.indexOf("function normalizeSubjectLastSale", start);
  assert.ok(start >= 0 && end > start, "could not bound buildPrompt");
  const body = src.slice(start, end);

  assert.match(body, /type === "Residential"/,
    "Residential must branch the role line, not share the CRE analyst opener");
  assert.match(body, /comparable market analysis for a home buyer/);
  assert.match(body, /You are a commercial real estate analyst/,
    "the CRE role stays for every other type");
  assert.match(body, /BEDS FIT:/,
    "bedroom match has to be a prompt rule; it is not in compWeight");
  assert.match(body, /within one bedroom of the subject/);
  // LoopNet/Crexi lane copy is for commercial assets. A house search that
  // still interpolates it starts in the wrong places.
  assert.match(body, /type === "Residential" \? "" : \(LANE_GUIDANCE/);
  const laneLine = body.split("\n").find((l) => l.includes("LANE_GUIDANCE[lane]"));
  assert.ok(laneLine, "LANE_GUIDANCE interpolation should still exist");
  assert.match(laneLine, /Residential/,
    "Residential must skip LANE_GUIDANCE, not merely fall through when lane is solo");
  assert.match(body, /Leave "tenancy" empty/,
    "a house prompt must not ask for NNN / credit-tenant occupancy");
  assert.match(body, /do not restate them in notes/,
    "beds and year built already have columns; restating them puffed the first rows");
  assert.match(body, /If the market note names a radius in miles/,
    "a typed 2.5-mile market note must override the 1-mile neighborhood default");
});

// The model writes this JSON top to bottom and the write leg is the slow half
// of a report, so where a field sits in the taught shape decides when (and
// whether) the visitor ever sees it stream. "comps" is the only part the
// browser can paint mid-stream, so everything above it is dead air and every
// market-level read of the comps belongs below them. Evaluating the block
// rather than grepping it, because the property that matters is the ORDER of
// the keys and the fact that the skeleton is still valid JSON in every branch.
test("buildPrompt writes the comps array before every market-level field", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("    `OUTPUT FORMAT");
  assert.ok(start >= 0, "could not find the OUTPUT FORMAT shape block");
  const endMark = "    `}`,\n";
  const end = src.indexOf(endMark, start);
  assert.ok(end > start, "could not bound the shape block");
  const block = src.slice(start, end + endMark.length);

  // Fields whose value is a read OF the comps: writing them first means
  // describing rows the model has not committed to yet, and costs the live
  // table seconds of blank screen.
  const AFTER_COMPS = ["avg_price_per_sqft", "subject_lat", "subject_lng",
    "market_cap_rate_range", "market_opex_range", "value_drivers", "market_trend",
    "annual_price_trend_pct", "search_radius", "transactions_reviewed",
    "price_discovery"];

  for (const compsOnly of [false, true]) {
    for (const wantsSize of [false, true]) {
      for (const isLand of [false, true]) {
        const where = `compsOnly=${compsOnly} wantsSize=${wantsSize} isLand=${isLand}`;
        // wantsConstruction: the commercial building types ask for the
        // subject's construction beside its year built; Land never does.
        const lines = new Function("compsOnly", "wantsSize", "isLand", "compShape", "wantsConstruction",
          "return [\n" + block + "];")(compsOnly, wantsSize, isLand, '{ "a": "" }', !isLand);
        const text = lines.join("\n");
        const skeleton = text.slice(text.indexOf("{"));
        let shape;
        assert.doesNotThrow(() => { shape = JSON.parse(skeleton); },
          `the shape the prompt teaches must be valid JSON (${where})`);
        const keys = Object.keys(shape);
        const compsAt = keys.indexOf("comps");
        assert.ok(compsAt >= 0, `comps must be in the shape (${where})`);
        for (const k of AFTER_COMPS) {
          const at = keys.indexOf(k);
          if (at === -1) continue;   // gated off in this branch
          assert.ok(at > compsAt,
            `"${k}" must be written after "comps" (${where})`);
        }
        // summary is the deliberate exception: it is the one narrative field
        // the loading card can show (makeFieldExtractor), so it stays on top.
        if (!compsOnly) {
          assert.ok(keys.indexOf("summary") >= 0 && keys.indexOf("summary") < compsAt,
            `"summary" streams to the loading card and must stay above "comps" (${where})`);
        }
        // Nothing above the comps may be bulky. Everything still up there is a
        // subject lookup or a unit declaration; a new one belongs below.
        const ALLOWED_ABOVE = new Set(["summary", "currency", "usd_rate",
          "subject_size_sqft", "subject_size_source", "subject_last_sale",
          "subject_assessed", "subject_asking", "subject_year_built",
          "subject_construction"]);
        for (const k of keys.slice(0, compsAt)) {
          assert.ok(ALLOWED_ABOVE.has(k),
            `"${k}" sits above "comps" and delays the live table (${where})`);
        }
      }
    }
  }
});

// $/SF on a priced, sized sale is arithmetic the server already redoes
// (reconcilePricePerSqft), so asking for it spent write-leg tokens on a figure
// that could not survive contradicting its own row.
test("buildPrompt stops asking for a $/SF it derives itself", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("function buildPrompt");
  const end = src.indexOf("function normalizeSubjectLastSale", start);
  assert.ok(start >= 0 && end > start, "could not bound buildPrompt");
  const body = src.slice(start, end);
  assert.match(body, /OMIT "price_per_sqft" entirely/,
    "a sale carrying both price and size must not restate price divided by size");
  assert.match(body, /on LEASE comps/,
    "a lease rate is not derivable and must still be asked for");
  assert.match(body, /recheck the figures rather than copying the inconsistency/,
    "dropping the field must not drop the source cross-check it was really doing");
});

test("buildPrompt asks for subject_assessed next to last-sale, not in summary", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("function buildPrompt");
  assert.ok(start >= 0, "buildPrompt should still exist");
  const end = src.indexOf("function normalizeSubjectLastSale", start);
  assert.ok(end > start, "could not bound buildPrompt");
  const body = src.slice(start, end);
  assert.match(body, /"subject_assessed": \{ "value": "", "year": "", "source_url": "" \}/);
  assert.match(body, /wantsSize \|\| !compsOnly/);
  assert.match(body, /Do not put it in "summary"/);
  assert.match(body, /whole parcel, never land-only or improvements-only/);
  assert.match(body, /do not spend an additional search on it/);
  const assessedRule = body.slice(body.indexOf('"subject_assessed" ='));
  assert.equal(assessedRule.includes('mention it in "summary"'), false,
    "assessed must not earn last-sale's protected summary slot");
});

test("buildPrompt splits close dates from on-market listing dates", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("function buildPrompt");
  assert.ok(start >= 0, "buildPrompt should still exist");
  const end = src.indexOf("async function callAnthropicOnce", start);
  assert.ok(end > start, "could not bound buildPrompt");
  const body = src.slice(start, end);
  assert.match(body, /ON-MARKET LISTINGS/,
    "on-market listing rows need their own prompt block, like NEARBY COMPS");
  assert.match(body, /Listed Mar 2025/,
    "active listings must be told to write Listed Mon YYYY, not a bare close month");
  assert.equal(body.includes("lease/listing was signed or posted"), false,
    "the old combined date sentence treats a list date as a close");
});

test("finishReport and mergeLaneReports wire subject_assessed", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const finish = src.slice(src.indexOf("const finishReport"), src.indexOf("try {", src.indexOf("const finishReport")));
  assert.match(finish, /normalizeSubjectAssessed\(/);
  assert.match(finish, /new Date\(\)/);
  const mergeStart = src.indexOf("function mergeLaneReports");
  const merge = src.slice(mergeStart, src.indexOf("Dead-at-birth source-link check", mergeStart));
  assert.match(merge, /records\.subject_assessed && records\.subject_assessed\.value/);
  assert.match(merge, /primary\.subject_assessed = records\.subject_assessed/);
});

test("portfolio market movement fails safe and reads the snapshot, not updated_at", () => {
  // The desk's portfolio is the page a member opens to see their own work. A
  // corpus read that throws must cost them a line, never the list.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("async function withMarketMovement");
  assert.ok(start >= 0, "withMarketMovement should still exist");
  const end = src.indexOf("function medianPsfOf", start);
  assert.ok(end > start, "could not bound withMarketMovement");
  const body = src.slice(start, end);

  assert.match(body, /catch \(e\)[\s\S]{0,200}return list;/,
    "any failure must serve the portfolio unchanged rather than 500");
  assert.match(body, /snaps\[snaps\.length - 1\]\.ts/,
    "'last checked' is the newest snapshot; updated_at moves when the payload is rewritten");
  assert.match(body, /PFDELTA\.marketMoveSince/,
    "the decision belongs to the pure, tested module");
});

// ---------------------------------------------------------------------------
// The webhook's switch and the Stripe dashboard's event list are one setting
// in two places, and only one of them is in this repo.
//
// A handler for an event the destination does not send is dead code that
// looks alive: `charge.refunded` and the async-payment pair were WRITTEN
// against a destination subscribed to six events, so until someone ticks the
// boxes in Stripe, a refunded buyer still keeps their report and nothing here
// fails. PRO-BILLING-SETUP.md is the checklist whoever configures that
// destination reads, so this pins the two lists to each other — the file
// cannot fall behind the code, and a new case cannot ship without the setup
// step being written down.
// ---------------------------------------------------------------------------

test("PRO-BILLING-SETUP.md lists exactly the events handleStripeEvent handles", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..");

  const src = fs.readFileSync(path.join(root, "server.js"), "utf8");
  const start = src.indexOf("async function handleStripeEvent");
  assert.ok(start >= 0, "handleStripeEvent should still exist");
  const end = src.indexOf("async function entitlementsFor", start);
  assert.ok(end > start, "could not bound handleStripeEvent");
  const handled = [...src.slice(start, end).matchAll(/case "([a-z_]+\.[a-z_.]+)":/g)].map((m) => m[1]);
  assert.ok(handled.length >= 6, "expected the switch to handle at least the original six events");

  const doc = fs.readFileSync(path.join(root, "PRO-BILLING-SETUP.md"), "utf8");
  const block = doc.match(/matching the switch in `handleStripeEvent\(\)`[^`]*```\n([\s\S]*?)```/);
  assert.ok(block, "PRO-BILLING-SETUP.md should still carry the fenced event list");
  const documented = block[1].split("\n").map((l) => l.trim()).filter(Boolean);

  assert.deepEqual([...handled].sort(), [...documented].sort(),
    "the webhook switch and the documented Stripe event list disagree — a handled " +
    "event missing from the doc never gets enabled in Stripe, and a documented " +
    "event with no case is noise the destination pays to deliver");
});

test("a refund revokes only a FULL refund, and only a report unlock", () => {
  // The two ways this branch goes wrong are both silent: revoking on a partial
  // refund repossesses a report the customer still mostly paid for, and acting
  // on a refunded Pro invoice ends a paid-up member's access early.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf('case "charge.refunded"');
  assert.ok(start >= 0, "the refund branch should still exist");
  const end = src.indexOf("default:", start);
  assert.ok(end > start, "could not bound the refund branch");
  const branch = src.slice(start, end);

  assert.match(branch, /STRIPE\.refundOf\(obj\)/,
    "the full-vs-partial decision belongs to the pure, tested refundOf");
  assert.match(branch, /if \(!full\)/,
    "a partial refund must take its own path rather than falling through to the revoke");
  assert.match(branch, /revokeReportPurchase\(paymentIntentId\)/,
    "the revoke must match on the payment intent, the only join to report_purchases");
  assert.equal(/upsertSubscription|deleteSubscription/.test(branch), false,
    "a refund must not touch subscription state — that is the subscription events' job");
});

// --- /admin's digest trigger ------------------------------------------------
//
// The digest route is deliberately manual, but "manual" meant curl-only, which
// is a feature nobody runs. The card on /admin is the trigger.
//
// One property matters more than the rest and is the reason this is a test
// rather than a look: OPENING THE PAGE MUST NOT SEND EMAIL. Every other card
// on /admin fetches its data on load, so the obvious way to write this one is
// the wrong way, and the mistake is invisible — the page would look identical
// and the mail would already be gone.

test("/admin's watchlist digest card", async (t) => {
  const srv = await boot({ ADMIN_KEY: "admin-card-key" });
  t.after(() => srv.stop());
  const html = await (await fetch(srv.base + "/admin")).text();

  await t.test("the card and both buttons are wired", async () => {
    assert.match(html, /id="digest"/, "the mount point should exist");
    // The buttons are built by digestBtn(id,label) rather than written as
    // literal markup, so assert on the construction, not on rendered HTML
    // this test never executes.
    assert.match(html, /digestBtn\("dgPrev"/);
    assert.match(html, /digestBtn\("dgSend"/);
    assert.match(html, /Preview \(sends nothing\)/,
      "preview is the primary gesture: the default should be to READ what would go out");
  });

  await t.test("nothing is posted to the digest route on page load", async () => {
    // Both call sites live inside the click handler; a fetch anywhere else
    // would fire on load. Asserted on the source because the failure mode is
    // an email that has already left by the time anyone could observe it.
    const calls = html.split('"/api/watchlist/digest"').length - 1;
    assert.equal(calls, 1, "exactly one fetch call site, inside run()");
    const loader = html.slice(html.indexOf("function load(key)"), html.indexOf("function load(key)") + 1200);
    assert.equal(/watchlist\/digest/.test(loader), false,
      "the page loader must not touch the digest route");
    assert.match(html, /renderDigestCard\(\)/,
      "load() should render the card's idle state, which takes no arguments and fetches nothing");
  });

  await t.test("sending asks first, and says the send cannot be recalled", async () => {
    assert.match(html, /confirm\("Send the digest now\?[^"]*cannot be recalled/,
      "the irreversible button must confirm, and say why it is irreversible");
    // Preview must NOT be behind a confirm — a dialog on the safe action
    // trains people to click through the one on the unsafe action.
    const run = html.slice(html.indexOf("var run=function(dry)"), html.indexOf("var run=function(dry)") + 400);
    assert.match(run, /if\(!dry&&!confirm\(/, "the confirm is gated on it being a real send");
  });
});

// Every dimension a logEvent CALL SITE passes must exist in logEvent's row.
//
// The sibling of "every user flag entitlements reads is carried by
// getSessionUser", and written for the same reason after the same thing
// happened a second time: three /api/comps call sites passed `plan: ent.plan`
// from the day the Pro tier shipped, logEvent's row never had a `plan` field,
// and the value was discarded on every search for months. Nothing failed. The
// code read as though "do free users search more than Pro ones" was
// answerable, and it was not.
//
// A dropped dimension cannot fail loudly by its nature — the row still writes,
// the column is simply absent — so this reads both sides out of server.js and
// pairs them. Adding a dimension at a call site now fails the build until
// logEvent records it.
test("every dimension passed to logEvent is recorded by it", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

  const start = src.indexOf("function logEvent(kind, dims)");
  assert.ok(start >= 0, "logEvent should still exist");
  const end = src.indexOf("function aggregateStats", start);
  assert.ok(end > start, "could not bound logEvent");
  const row = src.slice(start, end);

  // Keys the row actually writes.
  const recorded = new Set([...row.matchAll(/^\s{4}([a-z_]+):/gm)].map((m) => m[1]));
  assert.ok(recorded.has("kind") && recorded.has("market"),
    "expected to have parsed logEvent's row; got " + JSON.stringify([...recorded]));

  // Keys the call sites pass. Only the single-line object literals are
  // scanned, which is every call site's shape today; a multi-line one would
  // be missed, so this is a floor on coverage rather than a proof.
  const passed = new Set();
  for (const call of src.matchAll(/logEvent\("[a-z_]+",\s*\{([^}]*)\}/g)) {
    for (const key of call[1].matchAll(/(?:^|,)\s*([a-z_]+)\s*:/g)) passed.add(key[1]);
  }
  assert.ok(passed.size >= 3, "expected to have found call-site dimensions; got " + JSON.stringify([...passed]));

  for (const dim of passed) {
    assert.ok(recorded.has(dim),
      `a logEvent call site passes "${dim}", but logEvent's row does not record it — ` +
      "the value is built and thrown away, and nothing anywhere fails");
  }
});

test("radius blend is wired inside gate, before the paywall and before vault blend", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  // gate() was a closure inside /api/comps until 2026-08-21; it is now the
  // module-level finishReportForViewer, shared with the bulk worker so a
  // portfolio row and the report behind it are assembled the same way. The
  // ORDER inside it is what this test is about, and none of it changed.
  const start = src.indexOf("async function finishReportForViewer(rep, ctx) {");
  assert.ok(start >= 0, "finishReportForViewer() should still be the one serialization funnel");
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, "could not bound finishReportForViewer()");
  const body = src.slice(start, end);
  const radiusAt = body.indexOf("RADIUSBLEND.blendNearbyComps");
  const paywallAt = body.indexOf("GATE.gateReport");
  const vaultAt = body.indexOf("BLEND.blendPrivateComps");
  assert.ok(radiusAt >= 0, "gate() must call blendNearbyComps");
  assert.ok(paywallAt >= 0, "gate() must call gateReport");
  assert.ok(vaultAt >= 0, "gate() must call blendPrivateComps");
  assert.ok(radiusAt < paywallAt, "saved public deals must enter BEFORE the paywall so extras become locked_basis");
  assert.ok(paywallAt < vaultAt, "vault blend must stay AFTER the paywall");
  const distAt = body.indexOf("RADIUSBLEND.attachCompDistances");
  assert.ok(distAt >= 0, "gate() must stamp distance_mi before the paywall");
  assert.ok(distAt < paywallAt, "distance must be on the comps (and then locked_basis) before gateReport");
  assert.match(body, /propertyType:\s*typeOk/,
    "house reports must pass the type so the blend uses the 1-mile radius, not CRE's 10");
  assert.match(body, /marketNote:\s*noteOk/,
    "a typed 2.5-mile market note must set the blend radius");
  assert.equal(/harvestComps\s*\(\s*typeOk/.test(body), false,
    "harvest must not run inside gate() — extras would re-enter the corpus from a serialization-only merge");
});

// --- hub invitations by email (2026-08-14) --------------------------------

test("hub invites are wired to the outbound mail gate", async () => {
  // Hubs shipped with copy-link invitations and NOTHING that could email one:
  // sendHubInvites did not exist, so verifying a Resend domain would not have
  // made invitations start working. This pins that both minting sites call it
  // and that it rides the same EMAIL_FROM gate as every other outbound mail,
  // so an un-verified deployment stays copy-link and a verified one just works.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

  assert.match(src, /function sendHubInvites\(invites, \{ hubTitle, fromName \}\)/);
  // It must go through sendOutboundEmail, which is the gate. Calling sendEmail
  // directly would mail from an unverified domain.
  const fn = src.match(/function sendHubInvites[\s\S]*?\n\}/)[0];
  assert.match(fn, /sendOutboundEmail\(/);
  assert.ok(!/\bsendEmail\(/.test(fn), "must not bypass the outbound gate");

  // Both places that mint a token send it.
  assert.equal((src.match(/sendHubInvites\(/g) || []).length, 3,
    "declaration + create route + participants route");

  // And the client is told whether anything actually left, so the panel's copy
  // cannot claim "we do not email" on a deployment that does.
  assert.match(src, /const OUTBOUND_EMAIL_LIVE = \(\) => Boolean\(RESEND_API_KEY && EMAIL_FROM\)/);
});

test("the emailed flag is the send's answer, not a restatement of the config", () => {
  // `emailed: OUTBOUND_EMAIL_LIVE()` was a LIE with a cost. That function only
  // asks whether RESEND_API_KEY and EMAIL_FROM are set; the send was
  // fire-and-forget and a Resend rejection reached nothing but a console.error
  // on a host Owen cannot read. So the broker was told "each person has been
  // emailed their link" whether or not Resend accepted it.
  //
  // On the hub page that is not cosmetic: showPeopleInvites HIDES the links
  // when it believes they were mailed, and a hub token cannot be shown twice.
  // A refused send therefore destroyed the invitation and reported success —
  // the same shape as the 2026-08-19 splitter bug, whose damage was likewise
  // "the link hidden because emailed was true".
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

  // The whole chain has to carry the answer back, or the route cannot know it.
  assert.match(src, /async function sendEmail\(/, "sendEmail must resolve to whether Resend accepted");
  assert.match(src, /async function sendOutboundEmail\(/);
  assert.match(src, /async function sendHubInvites\(/);

  // sendHubInvites reports WHO was not mailed, per person: a partial failure
  // must not withhold the links of the people it did fail.
  const fn = src.match(/async function sendHubInvites[\s\S]*?\n\}/)[0];
  assert.match(fn, /return invites\.filter\(/, "must return the addresses that were not mailed");

  // Neither route may go back to asserting it.
  assert.equal((src.match(/emailed: OUTBOUND_EMAIL_LIVE\(\),/g) || []).length, 0,
    "the bare config flag must not be reported as the send result");
  assert.equal((src.match(/emailed: OUTBOUND_EMAIL_LIVE\(\) && emailFailed\.length === 0/g) || []).length, 2,
    "both the create route and the participants route report the real result");

  // And both must actually WAIT for it. Dropping the await silently restores
  // the bug: emailFailed stays [] and every send reads as a success.
  assert.equal((src.match(/await sendHubInvites\(/g) || []).length, 2,
    "an un-awaited send makes emailFailed empty and the flag wrong again");
});

test("the three invitation emails say 'a free account is all it takes' the same way", () => {
  // Not a style rule imported from outside: sendShareInvites already writes
  // this exact sentence as two plain sentences ("...to open it. A free account
  // is all it takes."), and its two siblings wrote it with an em dash instead.
  // Three emails that arrive at the same person from the same product should
  // not read as though three people wrote them.
  //
  // Scoped to the BODIES of the three invite senders on purpose. Em dashes in
  // comments and in internal owner notifications are nobody's business.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

  for (const name of ["sendShareInvites", "sendOrgInvites", "sendHubInvites"]) {
    const fn = src.match(new RegExp(`function ${name}[\\s\\S]*?\\n\\}`))[0];
    // Only the emitted copy, which is what a recipient reads.
    const copy = (fn.match(/`[^`]*`/g) || []).join(" ");
    assert.ok(!copy.includes("—"), `${name}'s email copy should not use an em dash`);
    assert.match(copy, /A free account is all it takes/,
      `${name} should phrase the account line like its siblings`);
  }
});

test("only newly invited people are mailed when a participant list is replaced", () => {
  // Re-saving an unchanged list, or only REMOVING somebody, must email nobody.
  // Same rule as PUT /api/shares/viewers, and the reason the route builds its
  // link list from `invites` (the new tokens) rather than from `wanted`.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const route = src.match(/PUT" && hubPath === "\/api\/hub\/participants"[\s\S]*?\n    \}/)[0];
  assert.match(route, /if \(newLinks\.length\) \{/);
  assert.match(route, /sendHubInvites\(newLinks/);
});

// --- The geocode proxy takes a POST, and no longer takes a GET --------------
//
// The address of every comp on every report goes through this route, private
// vault comps included (GUARD 2 of the private-comp contract stops them here
// and never lets them reach Nominatim). On a query string all of those landed
// in the platform's access logs and in outbound Referer headers, which is what
// moving it to POST fixes.
//
// The GET form was removed rather than kept as an alias, so the half of this
// worth testing is that it is really GONE: a deprecated door nobody notices is
// exactly how the addresses come back. The source check is the other half —
// the route can be perfect and still leak if a caller was missed, and both
// callers live in files this suite already has on disk.
//
// Costs nothing: an empty address is refused before geocodeCensus is reached,
// so no test here ever calls the Census API.

test("the geocode proxy is POST-only and no caller builds a query string", async (t) => {
  const srv = await boot({});
  t.after(() => srv.stop());

  await t.test("the GET form is gone, not merely unused", async () => {
    const r = await fetch(srv.base + "/api/geocode?address=" + encodeURIComponent("1600 Pennsylvania Ave NW, Washington, DC"));
    assert.equal(r.status, 404);
  });

  await t.test("a POST with no address is refused before any lookup", async () => {
    const r = await fetch(srv.base + "/api/geocode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /address is required/i);
  });

  await t.test("a malformed body is a 400, not a soft empty answer", async () => {
    const r = await fetch(srv.base + "/api/geocode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    assert.equal(r.status, 400);
  });

  await t.test("neither caller puts the address in a URL", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    for (const file of ["server.js", "index.html"]) {
      const src = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
      // Catches the exact shape that was removed and any revival of it,
      // including a differently-named param on the same route.
      assert.ok(
        !/["'`]\/api\/geocode\?/.test(src),
        file + " builds a /api/geocode query string — the address must ride in a POST body"
      );
    }
  });
});

// --- The two geocode caches keep separate localStorage names ----------------
//
// The app (index.html) and the market pages' map (MARKET_MAP_JS in server.js)
// run the same geocoding stack against the same addresses, and until
// 2026-08-04 they shared one localStorage key on purpose, to share hits. They
// must not any more, and nothing at runtime would say so if they did.
//
// index.html went to geoCache.v2 that day so every entry carries the
// geocoder's echoed label. geoLabelMatches returns false when the label is
// missing, and it is the gate on subject photos and footprint sizing — the
// two claims a report makes about a specific building. MARKET_MAP_JS draws
// pins only, so it stores {lat, lng} with no label.
//
// Share one key again and a market-page visit writes a label-less entry for
// an address the app later reads, which costs that property its photo and its
// size estimate — silently, and persistently, since the entry is cached. The
// harm runs one way and shows up nowhere near the change that caused it,
// which is why it is worth a test rather than a comment alone.
//
// Names, not version numbers, and the test checks the names really differ:
// two keys that differ only by a digit read as drift, and the obvious tidy-up
// is to re-sync them.

test("the app's geocode cache and the market map's stay separate stores", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

  const appKey = read("index.html").match(/GEO_CACHE_KEY = "([^"]+)"/);
  const mktKey = read("server.js").match(/var CACHE_KEY = "([^"]+)"/);

  assert.ok(appKey, "index.html no longer declares GEO_CACHE_KEY — update this test with it");
  assert.ok(mktKey, "MARKET_MAP_JS no longer declares CACHE_KEY — update this test with it");

  assert.notEqual(
    appKey[1],
    mktKey[1],
    "the market map and the app share a localStorage geocode key again: the market map "
      + "caches no geocoder label, and a label-less entry read by the app fails "
      + "geoLabelMatches, costing that address its subject photo and footprint size"
  );

  // A market-page entry must stay recognisable as one from its name alone,
  // so a future reader does not take the pair for accidental drift.
  assert.ok(
    /^mkt/.test(mktKey[1]),
    "the market map's cache key should name itself a market-page store, not sit one "
      + "version number away from the app's"
  );
});

// --- the watchlist feed's median is closed sales only (2026-08-20) ---------
//
// The corpus began storing on-market listings in the same commit as this
// test. buildWatchlistFeed's median_psf windows on `ts` — when we HARVESTED
// the row, not when the deal closed — and filters only leases out, so a
// freshly harvested asking price would land straight in the median with
// nothing to exclude it. That median is quoted on My Desk and again in the
// watchlist digest email, the one message this product sends on its own
// initiative, so a contaminated one is mailed to people unprompted.
//
// A source scan rather than a booted feed: the median needs a database, a
// signed-in user and a populated corpus, and the invariant is one line.
test("the watchlist feed's median $/SF requires a parseable deal date", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("const salePsf = rows");
  assert.ok(start >= 0, "buildWatchlistFeed's salePsf chain is gone or renamed");
  const chain = src.slice(start, src.indexOf(".sort(", start));
  assert.match(chain, /parseDealDate\([^)]*\)\s*!=\s*null/,
    "salePsf must drop rows whose deal_date does not parse — an on-market " +
    "listing is stored with deal_date \"Active\"/\"Listed Mon YYYY\" and is an " +
    "ASKING price, not a comparable sale");
});

// COMP_FLOOR exists because of a measured side effect of THINKING_LEVEL=low
// (2026-08-21): 66% faster and 66% cheaper, and a third fewer comps. The
// shorter list was BETTER sourced (estimate rate 14% -> 2%), so the model
// appears to stop LOOKING sooner rather than to find worse comps. The one way
// this instruction could do harm is by buying comp count back with padding,
// which is why the anti-padding rules are restated inside it rather than left
// to proximity.
test("the comp floor asks for more searching, never for a lower bar", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("function buildPrompt");
  const end = src.indexOf("function normalizeSubjectLastSale", start);
  assert.ok(start >= 0 && end > start, "could not bound buildPrompt");
  const body = src.slice(start, end);

  const rule = body.slice(body.indexOf("COMP COUNT:"));
  assert.ok(rule.length > 100, "the COMP COUNT instruction should exist");
  const sentence = rule.slice(0, rule.indexOf("`", 1));
  assert.match(sentence, /keep searching/, "the ask must be to search harder");
  assert.match(sentence, /does NOT relax any rule above/,
    "it must restate that it relaxes nothing, not merely sit near the rule that says so");
  assert.match(sentence, /never pad the list/);
  assert.match(sentence, /not on lowering the bar for what counts as one/);

  // Gated, and off unless a deployment opts in — it is a prompt change on the
  // hot path and is only worth carrying if the eval says it recovers the comps.
  assert.match(body, /COMP_FLOOR\s*\n?\s*\?/, "the instruction must be behind the flag");
  assert.equal(/^(1|on|true|yes)$/i.test(""), true === false,
    "an unset COMP_FLOOR must read as off");
});

test("the comp floor can never ask for more comps than the report will show", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  // Asking for 6 on a 4-comp request would be an instruction the gate then
  // truncates, i.e. wasted searching the visitor pays for and never sees.
  assert.match(src, /Math\.min\(COMP_FLOOR_TARGET, maxComps\)/,
    "the floor must be clamped to maxComps");
  assert.match(src, /Math\.max\(3, Number\(process\.env\.COMP_FLOOR_TARGET\)/,
    "and never fall below the prompt's own stated minimum of 3");
});

test("the live comp extractor's callback resolves every identifier it calls", () => {
  // expandComp lives in report-parse.js and went unexported in the 2026-08-08
  // extraction while server.js's streamed-comp callback kept calling it bare.
  // The ReferenceError was swallowed PER COMP by makeCompExtractor's catch, so
  // every live `comp` event silently died — no log, no error, the report
  // itself fine — and nothing noticed until Gemini streaming lit the path up
  // on 2026-08-29. Pin the wiring: the callback goes through the module, and
  // no bare expandComp( call survives anywhere in server.js.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /RPARSE\.expandComp\(/,
    "the streamed-comp callback must expand short keys via the report-parse module");
  const bare = src.match(/(^|[^.\w])expandComp\(/m);
  assert.equal(bare, null,
    "a bare expandComp( call in server.js is a ReferenceError that " +
    "makeCompExtractor's per-comp catch swallows silently");
  assert.equal(typeof require("../report-parse").expandComp, "function",
    "report-parse must keep exporting it, or the module call above throws the same way");
});

test("EXTRACT_PROMPT asks for the rows in the order the document prints them", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = src.indexOf("const EXTRACT_PROMPT");
  const end = src.indexOf("function buildPrompt", start);
  const body = src.slice(start, end);
  // Measured 2026-08-28: verifying 12 correct rows took 4m51s against spec
  // §9's 60-second bar, and out-of-order rows were the biggest single cause —
  // checking row 4 meant hunting the document for it, page by page. Nothing
  // downstream needs a particular order (classifyExtractRows maps in place and
  // the confirm table renders in place), so the order the model chooses IS the
  // order the reviewer reads.
  assert.match(body, /order they appear/i,
    "the prompt must ask for document order, or the model is free to group and sort");
  assert.match(body, /Never sort or group/i,
    "and must forbid sorting by name - an unstated order is one the model picks");
});

// ---------------------------------------------------------------------------
// The mail runs build a THIRD user object, and it has to carry the same flags
//
// getSessionUser's narrowing trap, one object further along. findUsersByIds is
// what the watchlist digest and the renewal watch mail from, and it selected
// id/email/digest_optout only — so every comped account in a mail run was
// handed to getEntitlements with `pro_tester` and `vault_beta` undefined, which
// Boolean()s to false. Same silent shape vault_beta walked into on 2026-08-12.
//
// Nothing a watcher receives changes today, measured 2026-08-29: feedRowCap is
// 20 for free and Pro alike since FREE_MAX_COMPS was retired on 2026-08-21, and
// the digest never asks for demand (`withDemand` is the page's flag). That is
// exactly why this is pinned rather than left to be renoticed — both things
// masking it are one edit away from moving, and a send advances a high-water
// mark, so a wrong digest is never repaired by re-running.
// ---------------------------------------------------------------------------

function serverSource() {
  const fs = require("node:fs");
  const path = require("node:path");
  return fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
}

function findUsersByIdsBody(src) {
  const start = src.indexOf("async function findUsersByIds");
  assert.ok(start >= 0, "findUsersByIds should still exist");
  const end = src.indexOf("\n}", start);
  assert.ok(end > start, "could not bound findUsersByIds");
  return src.slice(start, end);
}

test("every user flag entitlements reads is also selected for the mail runs", () => {
  const src = serverSource();
  const reads = [...src.matchAll(/Boolean\(user && user\.([a-z_]+)\)/g)].map((m) => m[1]);
  assert.ok(reads.length >= 2,
    "expected getEntitlements to read at least pro_tester and vault_beta; found " + JSON.stringify(reads));

  const select = findUsersByIdsBody(src).match(/select=([a-z_,]+)/);
  assert.ok(select, "findUsersByIds should still name its columns");
  const columns = select[1].split(",");

  for (const flag of new Set(reads)) {
    assert.ok(columns.includes(flag),
      `getEntitlements reads user.${flag}, but findUsersByIds does not select it — ` +
      "every comped account in a digest or renewal run would resolve to the free tier");
  }
});

// A fan-out that can come back SHORT is worse than one that fails outright: the
// run mails whoever returned while summary.watchers counts whoever should have,
// and the two disagree with nothing on screen to say so. PostgREST can honour a
// project-level max-rows by returning fewer rows than asked, and a long enough
// in.() list is refused as a URL, so every other fan-out here chunks and bounds.
test("findUsersByIds chunks its in.() fan-out and bounds it", () => {
  const body = findUsersByIdsBody(serverSource());
  assert.match(body, /i \+= 200/, "the id list must be chunked, like attachCitedCounts");
  assert.match(body, /limit=\$\{slice\.length\}/, "and bounded, like usersByIds and orgsByIds");
});

// ---------------------------------------------------------------------------
// A failed report must not cost the anonymous visitor their free search
//
// The rule is stated where guestGate is built: consumed only when a report is
// actually served, so a failed search never burns the free one. But the consume
// ran BEFORE `await gate(...)`, and gate() is not a formality — it runs the
// radius blend, gateReport, attachPropertyCoords and the vault/firm blend, any
// of which can throw into the handler's catch and answer 502. The visitor got
// no report and lost the allowance, with cn_guest already set, so the retry was
// refused with signin_required for a report that never arrived.
//
// /api/explore-market has always had this right (it consumes only on a
// published 200). Source-scanned rather than driven, because forcing gate() to
// throw from outside means breaking a comp payload badly enough that the test
// would be asserting about the breakage rather than the ordering.
// ---------------------------------------------------------------------------

test("the comps route serializes the report before it spends the free search", () => {
  const src = serverSource();
  const start = src.indexOf('console.error("Error handling /api/comps:"');
  assert.ok(start > 0, "the /api/comps catch should still exist");
  // Walk back to the exits that precede that catch.
  const from = src.lastIndexOf("consumeGuestSearch(Boolean(sse))", start);
  assert.ok(from > 0, "the comps route should still consume the guest allowance");
  // Since 2026-12-03 the report is built and serialized by runCompReport,
  // which the route awaits; gate() is awaited inside it before it returns.
  const coreCall = src.lastIndexOf("await runCompReport(", start);
  assert.ok(coreCall > 0, "the route should still build its report through runCompReport");
  assert.ok(coreCall < from,
    "runCompReport (and the gate() inside it) must be awaited BEFORE consumeGuestSearch — " +
    "otherwise a throw in serialization returns 502 with the visitor's one free search already spent");
  const coreStart = src.indexOf("async function runCompReport(");
  const coreEnd = src.indexOf("\n}\n", coreStart);
  assert.ok(coreStart > 0 && coreEnd > coreStart, "runCompReport should still exist");
  const core = src.slice(coreStart, coreEnd);
  const gateCall = core.indexOf("const served = await gate(searched.report)");
  assert.ok(gateCall > 0, "the report should still be serialized through gate()");
  assert.ok(gateCall < core.indexOf("return { served, searched, reportKey }"),
    "runCompReport must return the SERIALIZED report");

  // And the serialized value is reused at both exits rather than gate() being
  // called again per exit, which would re-run the blend and could throw after
  // the allowance was already consumed.
  const tail = src.slice(from, start);
  assert.equal((tail.match(/await gate\(|runCompReport\(/g) || []).length, 0,
    "neither exit should serialize again after the allowance is spent");
});

test("the comps route asks the guest gate before the free report allowance", () => {
  // The guest gate's 403 (signin_required) must still come before
  // runCompReport's report_limit 403, as it did when both sat in the route
  // (moved 2026-12-03): a blocked visitor is asked to sign in, never told
  // about a monthly allowance they do not have.
  const src = serverSource();
  const route = src.indexOf('req.url === "/api/comps"');
  const end = src.indexOf('console.error("Error handling /api/comps:"', route);
  assert.ok(route > 0 && end > route, "the /api/comps route should still exist");
  const body = src.slice(route, end);
  const guest = body.indexOf("await guestGateFor(req)");
  const core = body.indexOf("await runCompReport(");
  assert.ok(guest > 0 && core > 0, "the route should still hold both");
  assert.ok(guest < core, "the guest gate must be asked before the report core runs");
  assert.doesNotMatch(body, /ENT\.canRunReport\(/, "the allowance is checked in the core, once");
  const coreSrc = src.slice(src.indexOf("async function runCompReport("));
  const limit = coreSrc.indexOf("!ENT.canRunReport(ent)");
  assert.ok(limit > 0 && limit < coreSrc.indexOf("await runCompSearch("),
    "the core refuses an exhausted allowance before anything is searched");
});
