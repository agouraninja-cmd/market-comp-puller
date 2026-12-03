"use strict";

// Small pure readers that live inside server.js, lifted out of its source
// and run: the report cache key, the corpus's number reader and (2026-12-03)
// the vault read's query and the recent-search payload. server.js
// cannot be required (it boots), and neither function touches anything but
// its arguments, so the text itself is evaluated. If either is renamed or
// stops being a plain top-level function, lift() fails loudly.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const VALUATION = require("../valuation.js");

const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8").replace(/\r\n/g, "\n");

// A top-level `function name(` up to its closing brace at column 0 (or the
// end of the line, for a one-liner).
function lift(name) {
  const at = src.indexOf(`\nfunction ${name}(`);
  assert.ok(at >= 0, `server.js no longer has a top-level function ${name}`);
  const lineEnd = src.indexOf("\n", at + 1);
  const firstLine = src.slice(at + 1, lineEnd);
  if (/\}\s*$/.test(firstLine)) return firstLine;
  const end = src.indexOf("\n}\n", at);
  assert.ok(end > at, `${name} has no closing brace at column 0`);
  return src.slice(at + 1, end + 2);
}

const { cacheKeyFor, corpusNum, firstNumber } = new Function("crypto",
  `${lift("firstNumber")}\n${lift("corpusNum")}\n${lift("cacheKeyFor")}\nreturn { cacheKeyFor, corpusNum, firstNumber };`)(crypto);

const key = (over) => cacheKeyFor({
  address: "500 Warehouse Way, Boise, ID", type: "Industrial", note: "", months: 24, maxComps: 8,
  txFocus: "both", subjectSizeSqft: "", verifiedComps: [], subjectDetails: {}, ...over,
});

test("the cache key tells a decimal figure from the figure without its point", () => {
  // Until 2026-11-10 every period was stripped as punctuation, so these pairs
  // shared one cache entry and a corrected search was served the report built
  // for the figure it replaced.
  assert.notEqual(key({ note: "within 2.5 miles" }), key({ note: "within 25 miles" }));
  assert.notEqual(key({ note: "1.5 mi" }), key({ note: "15 mi" }));
  assert.notEqual(key({ type: "Land", subjectDetails: { lot_acres: "2.4" } }),
    key({ type: "Land", subjectDetails: { lot_acres: "24" } }));
  assert.notEqual(key({ note: ".5 miles" }), key({ note: "5 miles" }));
});

test("the cache key still ignores decorative punctuation and spacing", () => {
  assert.equal(key({ address: "500 Warehouse Way, Boise, ID" }), key({ address: "500 Warehouse Way,Boise,  ID." }));
  assert.equal(key({ address: "12 N. Main St., Boise, ID" }), key({ address: "12 N Main St, Boise, ID" }));
  assert.equal(key({ note: "Near the airport." }), key({ note: "near the airport" }));
  assert.equal(key({ note: "Dock-high, rail spur." }), key({ note: "dock-high,rail spur" }));
  // And a search with no decimals in it keeps the key it always had. (A house:
  // the commercial building searches were re-keyed on purpose on 2026-11-27,
  // the next test.)
  const before = crypto.createHash("sha256")
    .update(["500 warehouse way, boise, id", "Residential", "near the airport", 24, 8, "both", "", ""].join("::")).digest("hex");
  assert.equal(key({ type: "Residential", note: "Near the airport." }), before);
});

// 2026-11-27. A report cached before the server began vetting and stamping
// the building's own sale carries no stamp, so for the 30 days it had left it
// would answer the same address with that sale ignored: the one place a
// member would look for the change and not find it. Those entries are
// retired once, by a salt on exactly the searches the rule covers. Everything
// else keeps its key, because every key that moves is a search billed twice.
test("a building search the own-sale rule covers is re-keyed once, and no other search moves", () => {
  const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
  const old = (over) => {
    const o = { address: "500 warehouse way, boise, id", type: "Industrial", months: 24, maxComps: 8, txFocus: "both", ...over };
    return [o.address, o.type, "", o.months, o.maxComps, o.txFocus, "", ""].join("::");
  };
  const covered = Object.keys(VALUATION.OWN_SALE_TYPES);
  assert.deepEqual(covered.slice().sort(), ["Industrial", "Office", "Retail"],
    "the rule's types moved: the list spelled out inside cacheKeyFor has to move with them");
  for (const type of covered) {
    assert.equal(key({ type }), sha(old({ type }) + "::own-sale-1"), type + " is re-keyed");
    assert.equal(key({ type, txFocus: "sales" }), sha(old({ type, txFocus: "sales" }) + "::own-sale-1"));
    // A leases-only search answers with a rent, and nothing leans on a sale there.
    assert.equal(key({ type, txFocus: "leases" }), sha(old({ type, txFocus: "leases" })), type + " leases-only keeps its key");
    // A city is not a building: the market pages and the Market Explorer
    // search "Boise, ID" and share these entries with the seed generator.
    assert.equal(key({ type, address: "Boise, ID" }), sha(old({ type, address: "boise, id" })), type + " at city level keeps its key");
  }
  for (const type of ["Residential", "Multifamily", "Land"]) {
    assert.equal(key({ type }), sha(old({ type })), type + " keeps its key");
  }
  // The subject details still ride after it, so two buildings at one address
  // stay two entries.
  assert.equal(key({ subjectDetails: { clear_height: "32" } }), sha(old({}) + "::own-sale-1::clear_height=32"));
  assert.notEqual(key({ subjectDetails: { clear_height: "32" } }), key({ subjectDetails: { clear_height: "24" } }));
});

test("corpusNum reads the first number written, not every digit in the text", () => {
  assert.equal(corpusNum("$7,750,000"), 7750000);
  assert.equal(corpusNum("$209"), 209);
  assert.equal(corpusNum(88), 88);
  assert.equal(corpusNum("$14.50/SF/yr NNN"), 14.5);
  // The shapes that used to come out wrong (see firstNumber's header).
  assert.equal(corpusNum("$7.00-$12.00/SF/yr NNN"), 7, "a range was unpriced (NaN)");
  assert.equal(corpusNum("$1.08/SF/month NNN ($12.96/SF/yr NNN)"), 1.08);
  assert.equal(corpusNum("$32.50 - $36.00/SF/yr"), 32.5);
  assert.equal(corpusNum("$115-$130"), 115, "not 115130");
  assert.equal(corpusNum("$28.00/SF/yr FSG, 3% bumps"), 28, "not 28.003");
  for (const blank of ["", null, undefined, "n/a", "Undisclosed", "$0", 0]) {
    assert.equal(corpusNum(blank), null, String(blank));
  }
});

test("firstNumber reads a size written with its unit", () => {
  assert.equal(firstNumber("25,000 sq. ft."), 25000);
  assert.equal(firstNumber("25,000 s.f."), 25000);
  assert.equal(firstNumber("12500"), 12500);
  assert.equal(firstNumber(".75 acres"), 0.75);
  assert.ok(Number.isNaN(firstNumber("unknown")));
});

test("ownCompsQuery builds the vault read it always did, user first", () => {
  // Pulled out of vaultReadPayload on 2026-12-03 for the Claude connector.
  // These are the strings vaultReadPayload built inline before, for the
  // values its own parsing produces.
  const VAULT = require("../broker-vault.js");
  const ownCompsQuery = new Function("VAULT", "VAULT_READ_MAX",
    `${lift("ownCompsQuery")}\nreturn ownCompsQuery;`)(VAULT, 1000);
  const id = "11111111-1111-4111-8111-111111111111";
  assert.equal(ownCompsQuery(id, { market: "", type: "", limit: 200, offset: 0 }),
    `broker_comps?user_id=eq.${id}&order=deal_date.desc.nullslast,id.asc&limit=200&offset=0`);
  assert.equal(ownCompsQuery(id, { market: "Boise, ID", type: "Industrial", limit: 1000, offset: 50 }),
    `broker_comps?user_id=eq.${id}&market=eq.Boise%2C%20ID&property_type=eq.Industrial` +
    "&order=deal_date.desc.nullslast,id.asc&limit=1000&offset=50");
  // A type off the list is dropped, as before, never passed through.
  assert.doesNotMatch(ownCompsQuery(id, { type: "Warehouse" }), /property_type/);
  // A second caller cannot put anything but a whole number into the address.
  const q = ownCompsQuery(id, { limit: "10&or=(user_id.eq.x)", offset: "-5" });
  assert.match(q, /&limit=10&offset=0$/);
  assert.ok(q.startsWith(`broker_comps?user_id=eq.${id}&`), "scoped by user_id first");
  assert.match(ownCompsQuery(id, { limit: 99999 }), /&limit=1000&/);
});

test("recentPayloadFor files a bulk row exactly as saveBulkValuationToRecents did", () => {
  // Pulled out on 2026-12-03 for the Claude connector. `before` is the inline
  // payload saveBulkValuationToRecents built until then, kept here verbatim
  // so the two can be compared byte for byte.
  const recentPayloadFor = new Function(`${lift("recentPayloadFor")}\nreturn recentPayloadFor;`)();
  const before = (job, item, report, valued) => ({
    meta: {
      address: item.address,
      type: job.property_type,
      note: job.note || "",
      months: job.months,
      txFocus: job.tx_focus || "both",
      generatedAt: (valued && valued.as_of) || new Date().toISOString(),
      subject: {
        sizeMin: (valued && valued.size_sqft) || (Number(item.size_sqft) > 0 ? Number(item.size_sqft) : null),
        sizeMax: (valued && valued.size_sqft) || (Number(item.size_sqft) > 0 ? Number(item.size_sqft) : null),
        priceMin: (item.subject && item.subject.asking) || null,
        priceMax: (item.subject && item.subject.asking) || null,
        noi: (item.subject && item.subject.noi) || null,
        capRate: (item.subject && item.subject.capRate) || null,
        details: (item.subject && item.subject.details) || {},
      },
      assumptions: null,
      curation: null,
    },
    data: report,
  });
  // The call saveBulkValuationToRecents now makes.
  const after = (job, item, report, valued) => recentPayloadFor({
    address: item.address, type: job.property_type, note: job.note, months: job.months,
    txFocus: job.tx_focus, generatedAt: valued && valued.as_of,
    sizeSqft: (valued && valued.size_sqft) || (Number(item.size_sqft) > 0 ? Number(item.size_sqft) : null),
    asking: item.subject && item.subject.asking, noi: item.subject && item.subject.noi,
    capRate: item.subject && item.subject.capRate, details: item.subject && item.subject.details,
  }, report);
  const report = { comps: [{ address: "1 A St" }], summary: "s" };
  const asOf = "2026-12-01T00:00:00.000Z";
  const cases = [
    [{ property_type: "Industrial", months: 24 }, { address: "1 A St, Boise, ID", size_sqft: 0 }, report, null],
    [{ property_type: "Office", months: 36, note: "corner", tx_focus: "sales" },
      { address: "2 B St, Boise, ID", size_sqft: "18000", subject: { asking: 2500000, noi: 180000, capRate: 7.2, details: { building_class: "A" } } },
      report, { as_of: asOf, size_sqft: 20000 }],
    [{ property_type: "Retail", months: 12 }, { address: "3 C St, Boise, ID", size_sqft: 5000, subject: {} },
      report, { as_of: asOf, size_sqft: 0 }],
  ];
  for (const [job, item, rep, valued] of cases) {
    // A null `valued` stamps the wall clock on both sides; take it out of
    // the comparison rather than racing it.
    const a = before(job, item, rep, valued), b = after(job, item, rep, valued);
    if (!valued) { a.meta.generatedAt = b.meta.generatedAt = "now"; }
    assert.equal(JSON.stringify(b), JSON.stringify(a), item.address);
  }
});
