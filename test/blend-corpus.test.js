// Radius corpus blend — saved public deals inside a nearby report.
//
// Spec: docs/superpowers/specs/2026-08-14-radius-corpus-blend-design.md

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  blendNearbyComps,
  toReportComp,
  parseCoords,
  milesBetween,
  RADIUS_MILES,
  RESIDENTIAL_RADIUS_MILES,
  radiusMilesFor,
  impliedSubjectPsf,
  samePriceTier,
  attachCompDistances,
} = require("../blend-corpus");

const BOISE = { lat: 43.615, lng: -116.2023 };
const NOW = Date.parse("2026-08-14T00:00:00Z");

function parseDealDate(s) {
  const t = String(s || "").trim();
  const m = t.match(/^([A-Za-z]{3,9})\s+((?:19|20)\d{2})$/);
  if (!m) return null;
  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const mo = months[m[1].slice(0, 3).toLowerCase()];
  return mo ? Number(m[2]) + (mo - 0.5) / 12 : null;
}

function keyOf(c) {
  const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  return [norm(c.address), norm(c.date || c.deal_date), norm(c.price_or_rate)].join("|");
}

function offsetMiles(from, milesNorth) {
  return { lat: from.lat + milesNorth / 69, lng: from.lng };
}

function row(over = {}) {
  const ll = over.ll || offsetMiles(BOISE, 5);
  return {
    address: "500 Nearby Rd, Garden City, ID",
    deal_date: "Mar 2026",
    transaction: "Sale",
    price_or_rate: "2500000",
    price_per_sqft: "85",
    size_sqft: "29400",
    source_type: "public_record",
    lat: String(ll.lat),
    lng: String(ll.lng),
    ...over,
    ll: undefined,
  };
}

function report(over = {}) {
  return {
    subject_lat: String(BOISE.lat),
    subject_lng: String(BOISE.lng),
    comps: [
      { address: "1 Search Ave, Boise, ID", date: "Feb 2026", price_or_rate: "3000000", source_type: "listing" },
    ],
    ...over,
  };
}

const OPTS = {
  months: 12,
  now: NOW,
  parseDealDate,
  keyOf,
  subjectAddress: "100 Subject St, Boise, ID",
};

test("parseCoords refuses missing, one-sided, blank, and Null Island", () => {
  assert.equal(parseCoords(null), null);
  assert.equal(parseCoords({}), null);
  assert.equal(parseCoords({ lat: "43.6" }), null);
  assert.equal(parseCoords({ lat: "", lng: "-116.2" }), null);
  assert.equal(parseCoords({ lat: null, lng: "-116.2" }), null);
  assert.equal(parseCoords({ lat: 0, lng: 0 }), null);
  const ll = parseCoords({ lat: "43.615", lng: "-116.2023" });
  assert.equal(ll.lat, 43.615);
  assert.equal(ll.lng, -116.2023);
});

test("milesBetween uses the same 3959-mile haversine as the report map", () => {
  const five = offsetMiles(BOISE, 5);
  const mi = milesBetween(BOISE, five);
  assert.ok(mi > 4.9 && mi < 5.1, `expected ~5 miles, got ${mi}`);
});

test("an in-range dated sale is appended as an ordinary report comp", () => {
  const out = blendNearbyComps(report(), [row()], OPTS);
  assert.equal(out.comps.length, 2);
  assert.equal(out.corpus_count, 1);
  const added = out.comps[1];
  assert.equal(added.address, "500 Nearby Rd, Garden City, ID");
  assert.equal(added.date, "Mar 2026");
  assert.equal(added.deal_date, undefined);
  assert.equal(added.from_corpus, true);
  assert.equal(added.source_type, "public_record");
  assert.equal(typeof added.distance_mi, "number");
  assert.ok(added.distance_mi > 4 && added.distance_mi < 6);
});

test("empty extras return the same object, with no corpus_count key", () => {
  const rep = report();
  const out = blendNearbyComps(rep, [], OPTS);
  assert.equal(out, rep);
  assert.equal("corpus_count" in out, false);
});

test("a deal more than 10 miles away is dropped", () => {
  const far = row({ ll: offsetMiles(BOISE, 15) });
  const out = blendNearbyComps(report(), [far], OPTS);
  assert.equal(out.comps.length, 1);
  assert.equal("corpus_count" in out, false);
});

test("the 10-mile boundary is inclusive", () => {
  const edge = offsetMiles(BOISE, 0);
  // Walk north until haversine says just inside / just outside.
  let inner = null, outer = null;
  for (let mi = 9.7; mi <= 10.4; mi += 0.05) {
    const pt = offsetMiles(BOISE, mi);
    const d = milesBetween(BOISE, pt);
    if (d <= RADIUS_MILES) inner = pt;
    if (d > RADIUS_MILES && !outer) outer = pt;
  }
  assert.ok(inner && outer, "need points on both sides of 10 miles");
  const inRep = blendNearbyComps(report(), [row({ ll: inner })], OPTS);
  const outRep = blendNearbyComps(report(), [row({ ll: outer })], OPTS);
  assert.equal(inRep.corpus_count, 1);
  assert.equal("corpus_count" in outRep, false);
});

test("a deal outside the lookback is dropped", () => {
  const old = row({ deal_date: "Mar 2024" });
  const out = blendNearbyComps(report(), [old], OPTS);
  assert.equal("corpus_count" in out, false);
});

test("an unparseable date (Active listing) is dropped", () => {
  const live = row({ deal_date: "Active" });
  const out = blendNearbyComps(report(), [live], OPTS);
  assert.equal("corpus_count" in out, false);
});

test("an unpriced row is dropped", () => {
  const out = blendNearbyComps(report(), [row({ price_or_rate: "", price_per_sqft: "" })], OPTS);
  assert.equal("corpus_count" in out, false);
});

test("an aggregate address is dropped", () => {
  const out = blendNearbyComps(report(), [row({ address: "Boise industrial market average" })], OPTS);
  assert.equal("corpus_count" in out, false);
});

test("a row with no coordinates is dropped, not guessed as same-city", () => {
  const out = blendNearbyComps(report(), [row({ lat: "", lng: "" })], OPTS);
  assert.equal("corpus_count" in out, false);
});

test("the subject property is never added as a comp of itself", () => {
  const self = row({ address: "100 Subject St, Boise, ID" });
  const out = blendNearbyComps(report(), [self], OPTS);
  assert.equal("corpus_count" in out, false);
});

test("a duplicate of a search comp is not added twice", () => {
  const dup = row({
    address: "1 Search Ave, Boise, ID",
    deal_date: "Feb 2026",
    price_or_rate: "3000000",
  });
  const out = blendNearbyComps(report(), [dup], OPTS);
  assert.equal(out.comps.length, 1);
});

test("estimate, news, and lease rows that pass the bars are kept", () => {
  const rows = [
    row({ address: "10 Guess St, Boise, ID", source_type: "estimate" }),
    row({ address: "11 News St, Boise, ID", source_type: "news", ll: offsetMiles(BOISE, 4) }),
    row({ address: "12 Lease St, Boise, ID", transaction: "Lease", ll: offsetMiles(BOISE, 3) }),
  ];
  const out = blendNearbyComps(report(), rows, OPTS);
  assert.equal(out.corpus_count, 3);
});

// --- 2026-11-10: the report's Sales-only / Leases-only focus ----------------
// The blend knew the property type and the lookback but not the focus, so a
// leases-only report gained saved SALES (and a leases-only bulk row was then
// priced from them) and a sales-only report gained saved leases.

test("a sales-only report takes no saved lease, and a leases-only one no saved sale", () => {
  const rows = [
    row({ address: "20 Sold St, Boise, ID" }),
    row({ address: "21 Leased St, Boise, ID", transaction: "Lease", ll: offsetMiles(BOISE, 3) }),
    // A blank transaction is a sale everywhere else in the app, so it is here.
    row({ address: "22 Unsaid St, Boise, ID", transaction: "", ll: offsetMiles(BOISE, 2) }),
  ];
  const added = (txFocus) =>
    blendNearbyComps(report(), rows, { ...OPTS, txFocus }).comps.slice(1).map((c) => c.address);
  assert.deepEqual(added("sales"), ["20 Sold St, Boise, ID", "22 Unsaid St, Boise, ID"]);
  assert.deepEqual(added("leases"), ["21 Leased St, Boise, ID"]);
  assert.equal(blendNearbyComps(report(), rows, { ...OPTS, txFocus: "leases" }).corpus_count, 1);
});

test("with no focus, or 'both', every transaction still joins", () => {
  const rows = [
    row({ address: "20 Sold St, Boise, ID" }),
    row({ address: "21 Leased St, Boise, ID", transaction: "Lease", ll: offsetMiles(BOISE, 3) }),
  ];
  for (const txFocus of ["both", undefined, null, "", "everything"]) {
    assert.equal(blendNearbyComps(report(), rows, { ...OPTS, txFocus }).corpus_count, 2, String(txFocus));
  }
});

test("a leases-only report with only saved sales nearby comes back untouched", () => {
  const rep = report();
  assert.equal(blendNearbyComps(rep, [row()], { ...OPTS, txFocus: "leases" }), rep);
});

// --- 2026-11-10: a saved house keeps its condition --------------------------
// FIELD_MAP predates the Residential `condition` field by three days and was
// never given it, so a blended house showed a blank Condition cell and
// VALUATION.conditionFit could not count it.

test("a saved house keeps its condition and beds through the blend", () => {
  const house = row({
    address: "12 Elm St, Boise, ID", ll: offsetMiles(BOISE, 0.4),
    beds_baths: "3 bd / 2 ba", condition: "Renovated",
  });
  const out = blendNearbyComps(report(), [house], { ...OPTS, propertyType: "Residential" });
  assert.equal(out.comps[1].condition, "Renovated");
  assert.equal(out.comps[1].beds_baths, "3 bd / 2 ba");
});

test("every per-type comp field the corpus stores survives the blend", () => {
  // TYPE_COMP_FIELDS lives in server.js (the prompt's source of truth), so it
  // is read from the source rather than required. A field added there and not
  // to FIELD_MAP is harvested, selected, and then dropped on the way out.
  const { FIELD_MAP } = require("../blend-corpus");
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "server.js"), "utf8");
  const block = /const TYPE_COMP_FIELDS = \{([\s\S]*?)\n\};/.exec(src);
  assert.ok(block, "TYPE_COMP_FIELDS not found in server.js");
  const fields = [...block[1].matchAll(/fields:\s*\[([^\]]*)\]/g)]
    .flatMap((m) => m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean));
  assert.ok(fields.includes("clear_height") && fields.includes("beds_baths"), "the scan read the map");
  for (const f of fields) assert.equal(FIELD_MAP[f], f, `FIELD_MAP is missing ${f}`);
});

test("missing subject coordinates leave the report untouched", () => {
  const rep = report({ subject_lat: "", subject_lng: "" });
  const out = blendNearbyComps(rep, [row()], { ...OPTS, subject: null });
  assert.equal(out, rep);
});

test("opts.subject is used when the report has no subject_lat", () => {
  const rep = report({ subject_lat: "", subject_lng: "" });
  const out = blendNearbyComps(rep, [row()], { ...OPTS, subject: BOISE });
  assert.equal(out.corpus_count, 1);
});

test("toReportComp never carries corpus plumbing columns", () => {
  const c = toReportComp(row({
    dedupe_key: "x", user_id: "nope", market: "Boise, ID", ts: "2026-08-14",
  }));
  assert.equal(c.dedupe_key, undefined);
  assert.equal(c.user_id, undefined);
  assert.equal(c.market, undefined);
  assert.equal(c.ts, undefined);
  assert.equal(c.from_corpus, true);
});

test("attachCompDistances stamps miles onto comps that already have a point", () => {
  const near = offsetMiles(BOISE, 2);
  const rep = report({
    comps: [{ address: "9 Old Cache Rd, Boise, ID", lat: String(near.lat), lng: String(near.lng) }],
  });
  const out = attachCompDistances(rep);
  assert.notEqual(out, rep, "must not mutate the cached report object");
  assert.equal(rep.comps[0].distance_mi, undefined);
  assert.equal(typeof out.comps[0].distance_mi, "number");
  assert.ok(out.comps[0].distance_mi > 1 && out.comps[0].distance_mi < 3);
});

test("attachCompDistances leaves unplaced comps and already-stamped comps alone", () => {
  const rep = report({
    comps: [
      { address: "no pin", date: "Feb 2026" },
      { address: "already", distance_mi: 3.1, lat: String(BOISE.lat), lng: String(BOISE.lng) },
    ],
  });
  const out = attachCompDistances(rep);
  assert.equal(out, rep);
  assert.equal(out.comps[0].distance_mi, undefined);
  assert.equal(out.comps[1].distance_mi, 3.1);
});

test("radiusMilesFor keeps CRE at 10 miles and houses at 1", () => {
  assert.equal(radiusMilesFor("Industrial"), RADIUS_MILES);
  assert.equal(radiusMilesFor("Office"), RADIUS_MILES);
  assert.equal(radiusMilesFor("Residential"), RESIDENTIAL_RADIUS_MILES);
  assert.equal(radiusMilesFor(""), RADIUS_MILES);
});

test("a market note of 2.5 miles is the house blend radius, not the 1-mile default", () => {
  assert.equal(radiusMilesFor("Residential", "2.5 miles"), 2.5);
  assert.equal(radiusMilesFor("Residential", "within 2.5 mi"), 2.5);
  const inner = row({ ll: offsetMiles(BOISE, 2.4), address: "40 Note Rd, Boise, ID" });
  const out = blendNearbyComps(report(), [inner], {
    ...OPTS, propertyType: "Residential", marketNote: "2.5 miles",
  });
  assert.equal(out.corpus_count, 1);
  const far = row({ ll: offsetMiles(BOISE, 5), address: "41 Past Rd, Boise, ID" });
  const past = blendNearbyComps(report(), [far], {
    ...OPTS, propertyType: "Residential", marketNote: "2.5 miles",
  });
  assert.equal("corpus_count" in past, false);
});

// ⚠ pair: blend-corpus.js parseRadiusMiles MIRRORS valuation.js's. One reads
// the note into the blend radius, the other into the hero's distance free
// pass, so the two are run over the same notes here and their source compared:
// a fix made to one copy alone must fail the build.
const RADIUS_NOTES = [
  ["2.5 miles", 2.5], ["within 2.5 mi", 2.5], ["2.5 mile radius", 2.5], ["0.5 miles", 0.5],
  [".5 miles", 0.5], ["within .25 mi", 0.25], ["1/2 mile", 0.5], ["1/4 mile radius", 0.25],
  ["1 1/2 miles", 1.5], ["within 2-3 miles", 3], ["<1 mile", 1], ["3mi", 3],
  ["I-84 corridor, 5 miles", 5], ["10 miles", 10],
  ["", null], [null, null], ["North Dallas submarket", null], ["5 min drive", null],
  ["1000 miles", null], ["1/0 mile", null],
];

test("both copies of parseRadiusMiles read a market note the same way", () => {
  const blend = require("../blend-corpus").parseRadiusMiles;
  const hero = require("../valuation").parseRadiusMiles;
  for (const [note, miles] of RADIUS_NOTES) {
    assert.equal(blend(note), miles, `blend-corpus.js: ${JSON.stringify(note)}`);
    assert.equal(hero(note), miles, `valuation.js: ${JSON.stringify(note)}`);
  }
  assert.equal(blend.toString().replace(/^\s+/gm, ""), hero.toString().replace(/^\s+/gm, ""),
    "the two function bodies must stay textually identical");
});

test("a half-mile note keeps the house blend inside half a mile", () => {
  // ".5 miles" read as 5, so this deal three miles out joined the report.
  const three = row({ ll: offsetMiles(BOISE, 3), address: "42 Far Side Rd, Boise, ID" });
  for (const note of [".5 miles", "1/2 mile"]) {
    assert.equal(radiusMilesFor("Residential", note), 0.5);
    const out = blendNearbyComps(report(), [three], { ...OPTS, propertyType: "Residential", marketNote: note });
    assert.equal("corpus_count" in out, false, note);
  }
});

test("a Residential report drops a deal 5 miles out that CRE would keep", () => {
  const five = row({ ll: offsetMiles(BOISE, 5) });
  const house = blendNearbyComps(report(), [five], { ...OPTS, propertyType: "Residential" });
  const warehouse = blendNearbyComps(report(), [five], { ...OPTS, propertyType: "Industrial" });
  assert.equal("corpus_count" in house, false);
  assert.equal(warehouse.corpus_count, 1);
});

test("a Residential report keeps a deal inside one mile", () => {
  const inner = row({ ll: offsetMiles(BOISE, 0.6), address: "12 Next St, Boise, ID" });
  const out = blendNearbyComps(report(), [inner], { ...OPTS, propertyType: "Residential" });
  assert.equal(out.corpus_count, 1);
  assert.ok(out.comps[1].distance_mi < 1);
});

test("impliedSubjectPsf is ask divided by size, and opts.subjectPsf wins", () => {
  const rep = report({
    subject_asking: { price: "$2,000,000" },
    subject_size_sqft: "4000",
  });
  assert.equal(impliedSubjectPsf(rep), 500);
  assert.equal(impliedSubjectPsf(rep, { subjectPsf: 450 }), 450);
  assert.equal(impliedSubjectPsf(report()), 0);
});

test("samePriceTier treats missing data as a match and a 2x miss as a different pocket", () => {
  assert.equal(samePriceTier(0, 500), true);
  assert.equal(samePriceTier(500, 0), true);
  assert.equal(samePriceTier(500, 500), true);
  assert.equal(samePriceTier(600, 500), true);   // 1.2x, inside 1.5x
  assert.equal(samePriceTier(250, 500), false);  // 2x, the $2M house vs $1M extras
});

test("Residential extras 2x off the asking $/SF are dropped even inside a mile", () => {
  const cheap = row({
    ll: offsetMiles(BOISE, 0.4),
    address: "8 Cheaper Ln, Boise, ID",
    price_or_rate: "1000000",
    size_sqft: "4000",
    price_per_sqft: "250",
  });
  const peer = row({
    ll: offsetMiles(BOISE, 0.5),
    address: "9 Peer St, Boise, ID",
    price_or_rate: "1900000",
    size_sqft: "4000",
    price_per_sqft: "475",
  });
  const rep = report({
    subject_asking: { price: "$2,000,000" },
    subject_size_sqft: "4000",
  });
  const out = blendNearbyComps(rep, [cheap, peer], { ...OPTS, propertyType: "Residential" });
  assert.equal(out.corpus_count, 1);
  assert.equal(out.comps[1].address, "9 Peer St, Boise, ID");
});

// ---------------------------------------------------------------------------
// Manufactured homes and houses stay apart (2026-11-16)
//
// A mobile home on a rented lot sells without its land, so its $/SF is not a
// house's. The live search keeps them apart; the blend's mile circle did not,
// and the price-tier test only fires when the subject has an asking price.
// ---------------------------------------------------------------------------
const { isManufacturedHome, searchIsManufactured } = require("../blend-corpus");

const house = (over = {}) => row({
  ll: offsetMiles(BOISE, 0.5), address: "1404 N Orchard St, Boise, ID 83706",
  price_or_rate: "$560,000", size_sqft: "1450", price_per_sqft: "386", ...over,
});
const trailer = (over = {}) => row({
  ll: offsetMiles(BOISE, 0.4), address: "6728 W Fairview Ave Trailer 20, Boise, ID 83704",
  price_or_rate: "$28,000", size_sqft: "460", price_per_sqft: "61",
  notes: "Mobile home on a rented lot.", ...over,
});
const houseComp = { address: "2010 W Franklin St, Boise, ID", date: "Apr 2026", price_or_rate: "$610,000", size_sqft: "1600" };
const trailerComp = { address: "7701 W Ustick Rd Trailer 59, Boise, ID", date: "Mar 2026", price_or_rate: "$53,000", size_sqft: "720", notes: "Manufactured home on a leased lot." };

test("isManufacturedHome reads a trailer or space number, or the words, and nothing else", () => {
  assert.equal(isManufacturedHome({ address: "6728 W Fairview Ave Trailer 20, Boise, ID" }), true);
  assert.equal(isManufacturedHome({ address: "100 Park Way Spc 14, Meridian, ID" }), true);
  assert.equal(isManufacturedHome({ address: "100 Park Way Space 3, Meridian, ID" }), true);
  assert.equal(isManufacturedHome({ address: "1238 N Sable Ln, Boise, ID", notes: "Manufactured home in Maple Grove Estates." }), true);
  assert.equal(isManufacturedHome({ address: "5 A St", notes: "Double-wide on its own acre." }), true);
  assert.equal(isManufacturedHome({ address: "1404 N Orchard St, Boise, ID" }), false);
  // A street NAMED with the word, a numbered lot, a suite, an apartment: not a mobile home.
  assert.equal(isManufacturedHome({ address: "12 Trailer Ridge Rd, Boise, ID" }), false);
  assert.equal(isManufacturedHome({ address: "88 Space Center Dr, Houston, TX" }), false);
  assert.equal(isManufacturedHome({ address: "W Neff St LOT 3, Boise, ID" }), false);
  assert.equal(isManufacturedHome({ address: "2201 L St NW Apt 704, Washington, DC" }), false);
  assert.equal(isManufacturedHome(null), false);
});

test("searchIsManufactured: the subject's address wins, else most of the search's own comps, else unknown", () => {
  assert.equal(searchIsManufactured(report({ comps: [houseComp] }), "6728 W Fairview Ave Trailer 51, Boise, ID"), true);
  assert.equal(searchIsManufactured(report({ comps: [trailerComp, trailerComp, houseComp] }), "1238 N Sable Ln, Boise, ID"), true);
  assert.equal(searchIsManufactured(report({ comps: [houseComp, trailerComp] }), "1404 N Orchard St, Boise, ID"), false);
  assert.equal(searchIsManufactured(report({ comps: [] }), "1404 N Orchard St, Boise, ID"), null);
});

test("a house search with no ask takes the saved house nearby, not the mobile home beside it", () => {
  const rep = report({ comps: [houseComp] });
  const out = blendNearbyComps(rep, [trailer(), house()], { ...OPTS, propertyType: "Residential" });
  assert.equal(out.corpus_count, 1);
  assert.equal(out.comps[1].address, "1404 N Orchard St, Boise, ID 83706");
});

test("a mobile-home search takes the saved mobile home, not the houses a mile around it", () => {
  const rep = report({ comps: [trailerComp] });
  const out = blendNearbyComps(rep, [house(), trailer()], {
    ...OPTS, propertyType: "Residential", subjectAddress: "6728 W Fairview Ave Trailer 51, Boise, ID 83704",
  });
  assert.equal(out.corpus_count, 1);
  assert.equal(out.comps[1].address, "6728 W Fairview Ave Trailer 20, Boise, ID 83704");
});

test("with no comps and a plain address nothing says which kind, so both join", () => {
  const out = blendNearbyComps(report({ comps: [] }), [house(), trailer()], { ...OPTS, propertyType: "Residential" });
  assert.equal(out.corpus_count, 2);
});

test("commercial blends never read the kind: a former manufactured-home plant is still a warehouse comp", () => {
  const plant = row({ notes: "Former manufactured home plant, 29,400 SF." });
  const out = blendNearbyComps(report(), [plant], { ...OPTS, propertyType: "Industrial" });
  assert.equal(out.corpus_count, 1);
});

test("Residential extras of any price join when there is no ask to compare", () => {
  const cheap = row({
    ll: offsetMiles(BOISE, 0.4),
    address: "8 Cheaper Ln, Boise, ID",
    price_per_sqft: "250",
  });
  const out = blendNearbyComps(report(), [cheap], { ...OPTS, propertyType: "Residential" });
  assert.equal(out.corpus_count, 1);
});

// ---------------------------------------------------------------------------
// A range-quoted price is still a price
//
// moneyNumber stripped every non-digit, which welds "$7.00-$12.00/SF/yr NNN"
// into "7.0012.00" — a two-decimal-point string Number() rejects as NaN. The
// row then read as unpriced and blendNearbyComps skipped a perfectly good saved
// deal. corpus-audit.js's hasPrice() reads the first numeric run for exactly
// this reason and says so in a comment, so the audit counted the same row as
// priced while the blend dropped it, and nothing reported the difference.
// ---------------------------------------------------------------------------
const { priced, salePsfOf } = require("../blend-corpus");

test("a range-quoted corpus row counts as priced", () => {
  assert.equal(priced({ price_or_rate: "$7.00-$12.00/SF/yr NNN" }), true);
  assert.equal(priced({ price_or_rate: "$5.50-$7.50/SF" }), true);
  assert.equal(priced({ price_per_sqft: "$95-$110" }), true);
  // Unchanged: a row with no numeric run at all still has no price.
  assert.equal(priced({ price_or_rate: "Undisclosed" }), false);
  assert.equal(priced({ price_or_rate: "Rate Upon Request" }), false);
  assert.equal(priced({ price_or_rate: "" }), false);
  assert.equal(priced({}), false);
});

test("a range yields its low end, and commas survive", () => {
  // Low end is the conservative read for a figure that goes on to price a comp.
  assert.equal(salePsfOf({ price_per_sqft: "$95-$110" }), 95);
  assert.equal(salePsfOf({ price_or_rate: "$5,500,000-$7,500,000", size_sqft: "10000" }), 550);
  assert.equal(salePsfOf({ price_or_rate: "$1,250,000", size_sqft: "10000" }), 125,
    "a comma-grouped total is still read whole, not as its first digit");
});

test("a $/SF-shaped range in the price column is still refused, not divided", () => {
  // The plausibility guard is what catches this: $5.50 over 10,000 SF is
  // $0.00055/SF, so the figure cannot be a total price and is not treated as one.
  assert.equal(salePsfOf({ price_or_rate: "$5.50-$7.50/SF", size_sqft: "10000" }), 0);
});

test("a blend picks up a range-priced deal it used to skip", () => {
  const report = { subject_lat: 43.6150, subject_lng: -116.2023, comps: [] };
  const rows = [{
    address: "900 Range Way, Boise, ID", market: "Boise, ID", property_type: "Industrial",
    transaction: "Sale", deal_date: "2026-06-01", source_type: "public_record",
    price_or_rate: "$5,500,000-$7,500,000", size_sqft: "10000",
    lat: 43.6155, lng: -116.2030,
  }];
  const out = blendNearbyComps(report, rows, {
    parseDealDate: (s) => {
      const m = /^(\d{4})-(\d{2})/.exec(String(s || ""));
      return m ? Number(m[1]) + (Number(m[2]) - 0.5) / 12 : null;
    },
    now: Date.parse("2026-08-29"),
    months: 24,
    propertyType: "Industrial",
  });
  assert.equal(out.comps.length, 1, "the range-priced deal now reaches the report");
  assert.match(out.comps[0].address, /900 Range Way/);
});

// --- Saved sales only when the search came back thin (2026-12-01) -----------
// Industrial, Office and Retail take saved SALES only when the search's own
// comps hold fewer than four priced sales; saved leases always join.

const BLEND = require("../blend-corpus");

function searchSales(n) {
  return Array.from({ length: n }, (_, i) => ({
    address: `${10 + i} Search Ave, Boise, ID`, date: "Feb 2026", transaction: "Sale",
    price_or_rate: "3000000", size_sqft: "30000", source_type: "listing",
  }));
}

test("a commercial report whose search kept four priced sales takes no saved sale", () => {
  const rep = report({ comps: searchSales(4) });
  for (const type of ["Industrial", "Office", "Retail"]) {
    const out = blendNearbyComps(rep, [row()], { ...OPTS, propertyType: type });
    assert.equal(out, rep, type);
  }
});

test("a commercial report with three priced sales still takes saved sales", () => {
  const out = blendNearbyComps(report({ comps: searchSales(3) }), [row()], { ...OPTS, propertyType: "Industrial" });
  assert.equal(out.corpus_count, 1);
  assert.equal(out.comps.length, 4);
});

test("saved leases join a filled commercial report all the same", () => {
  const lease = row({ address: "700 Lease Ln, Boise, ID", transaction: "Lease", price_or_rate: "$12.00/SF/yr", price_per_sqft: "12" });
  const out = blendNearbyComps(report({ comps: searchSales(5) }), [row(), lease], { ...OPTS, propertyType: "Office" });
  assert.equal(out.corpus_count, 1);
  assert.equal(out.comps[out.comps.length - 1].address, "700 Lease Ln, Boise, ID");
});

test("only priced sales the valuation can read count toward the four", () => {
  // Leases, unpriced sales and a sale with a price but no size are not a $/SF.
  const comps = searchSales(3).concat([
    { address: "1 L St, Boise, ID", transaction: "Lease", price_or_rate: "$10/SF/yr", price_per_sqft: "10" },
    { address: "2 U St, Boise, ID", transaction: "Sale", price_or_rate: "Undisclosed" },
    { address: "3 N St, Boise, ID", transaction: "Sale", price_or_rate: "$2,000,000" },
  ]);
  assert.equal(BLEND.searchPricedSales({ comps }), 3);
  const out = blendNearbyComps(report({ comps }), [row()], { ...OPTS, propertyType: "Retail" });
  assert.equal(out.corpus_count, 1);
  // A saved deal already in the list does not count as the search's.
  assert.equal(BLEND.searchPricedSales({ comps: searchSales(3).concat([{ ...searchSales(1)[0], from_corpus: true }]) }), 3);
});

test("houses, apartments, land and an untyped call blend as before", () => {
  const rep = report({ comps: searchSales(6) });
  for (const type of ["Residential", "Multifamily", "Land", undefined]) {
    const near = row({ ll: offsetMiles(BOISE, 0.5) });
    const out = blendNearbyComps(rep, [near], { ...OPTS, propertyType: type });
    assert.equal(out.corpus_count, 1, String(type));
  }
});

test("thinOnly: false (CORPUS_RADIUS_THIN=off) blends a filled commercial report", () => {
  const out = blendNearbyComps(report({ comps: searchSales(6) }), [row()], { ...OPTS, propertyType: "Industrial", thinOnly: false });
  assert.equal(out.corpus_count, 1);
  assert.equal(BLEND.THIN_BELOW, 4);
  assert.deepEqual(Array.from(BLEND.THIN_ONLY_TYPES).sort(), ["Industrial", "Office", "Retail"]);
});
