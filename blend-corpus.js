// ---------------------------------------------------------------------------
// Radius corpus blend — saved public deals, inside the report that is
// searching near them.
//
// Spec: docs/superpowers/specs/2026-08-14-radius-corpus-blend-design.md
//
// PURE, like blend-comps.js: no I/O, no clock reads (the caller passes `now`),
// no Census. server.js owns the corpus read and the geocode. That is what lets
// `npm test` prove "in range" without a network, and what keeps a mile rule
// from silently becoming "same city" because the module got tired of missing
// coordinates. Residential is 1 mile unless the market note names a radius
// (a "2.5 miles" note is the neighborhood for that search); CRE is 10.
//
// ---------------------------------------------------------------------------
// THE RULE: BLEND AT SERIALIZATION, BEFORE THE PAYWALL, NEVER AT GENERATION
// ---------------------------------------------------------------------------
// Mirror of blend-comps.js, with one extra constraint: these rows are PUBLIC,
// so they must run through gateReport() the way search comps do. A free
// visitor's extra saved deals become locked_basis. Blending them after the
// gate would print their addresses on a 4-comp report.
//
//   search -> parse -> harvestComps()              <- public report only
//                   -> cache write                 <- public report only
//                   -> maybePublishMarketSnapshot() <- public report only
//                   -> blendNearbyComps()          <- saved public deals HERE
//                   -> gateReport()
//                   -> blendPrivateComps()         <- vault, after the paywall
//                   -> response
//
// Blend before the cache write and every later visitor of that address gets a
// frozen extra set that never picks up deals harvested after the cache write,
// which is the opposite of "every transaction in the area joins the math."
// Blend before harvestComps() and the extras are already in the corpus, so the
// write is a no-op — but the cache would then store them, and a CORPUS_RADIUS=off
// rollback would not actually roll back cached reports.
// ---------------------------------------------------------------------------

const { isAggregateAddress } = require("./corpus-audit.js");
const { sameBuilding, salePsfOf: valuationPsfOf } = require("./valuation.js");

// ---------------------------------------------------------------------------
// SAVED SALES ONLY WHEN THE SEARCH CAME BACK THIN (2026-12-01)
// ---------------------------------------------------------------------------
// For Industrial, Office and Retail, saved SALES join a report only when the
// search's own comps hold fewer than THIN_BELOW priced sales (a $/SF the
// valuation can read). Saved leases still join every report as before.
//
// Why: the search picks comps for THIS building (its size, age, submarket and
// kind), and the saved deals are every sale of the type within ten miles, most
// of them listings (836 of the 980 corpus rows on 2026-12-01) and many of those
// asking prices under a sale date (corpus.md). On a report the search already
// filled, they diluted the comps that were chosen. Measured on the truth test
// (scripts/truth-test.js), 45 sold buildings searched twice, the kept reports
// replayed three ways, valued by the production math:
//
//                         pass 1 mean miss   pass 2 mean miss
//   search comps only          33.4%             36.4%
//   every report blended       37.0%             37.8%   (before this)
//   blended only when thin     32.5%             34.3%   (this)
//
// Against what members got before, this was closer on 16 and 14 buildings and
// further on 10 and 7; against the search alone, closer on 8 and 9, further
// on 2 and 4, so when the search is thin the saved deals still help. The cut
// at 4 was the best of 3, 4, 5 and 6 on both passes, and it is the line the
// rest of the product already draws: four sale comps is where the hero's
// range is trimmed and where comp-fit.js spends a wider search.
//
// Only the three types it was measured on. Houses keep their one-mile blend
// (the truth set holds none), and Multifamily and Land were not measured.
// `opts.thinOnly === false` (server.js CORPUS_RADIUS_THIN=off) blends every
// report, as before.
const THIN_BELOW = 4;
const THIN_ONLY_TYPES = new Set(["Industrial", "Office", "Retail"]);

// Priced sale comps the search itself returned: rows the valuation can read a
// $/SF from (valuation.js's own reading, so "priced" means what the range
// means by it). Saved deals already blended in do not count.
function searchPricedSales(report) {
  const comps = report && Array.isArray(report.comps) ? report.comps : [];
  return comps.filter((c) => c && typeof c === "object" && c.from_corpus !== true
    && !isLeaseRow(c) && valuationPsfOf(c) > 0).length;
}

// Whether saved SALES may join this report.
function salesBlendAllowed(report, propertyType, thinOnly) {
  if (thinOnly === false || !THIN_ONLY_TYPES.has(propertyType)) return true;
  return searchPricedSales(report) < THIN_BELOW;
}

const RADIUS_MILES = 10;
// Houses trade by neighborhood, not metro. The search prompt already asks
// for comps within about a mile; auto-including every saved deal inside the
// CRE 10-mile circle undoes that and prices a $2M home off $800k sales from
// the next pocket over. Industrial / office / retail stay at 10.
const RESIDENTIAL_RADIUS_MILES = 1;
// A house more than 1.5× the subject's implied $/SF (from the ask ÷ size)
// is a different product even when it sits inside that mile — the other
// side of a highway, a cheaper subdivision. Missing ask or size is
// neutral: the 1-mile radius still holds. CRE is not filtered this way;
// warehouse $/SF routinely spans more than 1.5× inside one submarket.
const RESIDENTIAL_PRICE_TIER_RATIO = 1.5;
const EARTH_MILES = 3959;

function radiusMilesFor(type, note) {
  const fromNote = parseRadiusMiles(note);
  if (fromNote != null) return fromNote;
  return type === "Residential" ? RESIDENTIAL_RADIUS_MILES : RADIUS_MILES;
}

// ⚠ MIRROR valuation.js parseRadiusMiles, body for body (its comment says
// what the pattern reads; test/blend-corpus.test.js compares the two). The
// blend radius and the distance free-pass must read the same market note the
// same way, or a "2.5 miles" search would auto-include a different circle
// than the one the hero treats as in-market.
function parseRadiusMiles(note) {
  if (note == null || note === "") return null;
  const m = String(note).match(
    /(?:^|[^\d.\/])(?:(?:(\d+)[\s-]+)?(\d+)\s*\/\s*(\d+)|(\d+(?:\.\d+)?|\.\d+))\s*(?:miles?|mi)\b/i);
  if (!m) return null;
  const n = m[4] != null ? Number(m[4]) : Number(m[1] || 0) + Number(m[2]) / Number(m[3]);
  return n > 0 && n <= 50 ? n : null;
}

const FIELD_MAP = {
  address: "address",
  deal_date: "date",
  date: "date",
  transaction: "transaction",
  price_or_rate: "price_or_rate",
  size_sqft: "size_sqft",
  price_per_sqft: "price_per_sqft",
  cap_rate: "cap_rate",
  tenancy: "tenancy",
  year_built: "year_built",
  construction: "construction",
  notes: "notes",
  source_url: "source_url",
  source_type: "source_type",
  clear_height: "clear_height",
  dock_doors: "dock_doors",
  building_class: "building_class",
  floor_plate: "floor_plate",
  center_type: "center_type",
  anchor_tenant: "anchor_tenant",
  units: "units",
  price_per_unit: "price_per_unit",
  lot_acres: "lot_acres",
  price_per_acre: "price_per_acre",
  zoning: "zoning",
  beds_baths: "beds_baths",
  // Added 2026-11-10: this map predates the field by three days, so a saved
  // house lost its condition on the way into a report. Every key of
  // server.js's TYPE_COMP_FIELDS belongs here; test/blend-corpus.test.js
  // reads that map and fails on the next one left out.
  condition: "condition",
  lat: "lat",
  lng: "lng",
};

function milesBetween(a, b) {
  if (!a || !b) return NaN;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return EARTH_MILES * 2 * Math.asin(Math.sqrt(h));
}

// BOTH OR NEITHER, and null is not a coordinate. Number(null) === 0 and
// Number("") === 0, so a missing pair would otherwise sit on Null Island and
// count as "within 10 miles" of nothing on this continent.
function parseCoords(row) {
  if (!row || typeof row !== "object") return null;
  const latRaw = row.lat;
  const lngRaw = row.lng;
  if (latRaw == null || lngRaw == null || latRaw === "" || lngRaw === "") return null;
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}

function coordsFromReport(report) {
  if (!report || typeof report !== "object") return null;
  return parseCoords({ lat: report.subject_lat, lng: report.subject_lng });
}

// A money figure out of a corpus cell.
//
// Reads the FIRST numeric run rather than stripping every non-digit, which is
// corpus-audit.js's hasPrice() rule and it is here because the two disagreed
// about the same column. Real corpus rows quote RANGES - the live table holds
// "$7.00-$12.00/SF/yr NNN" - and stripping non-digits welds that into
// "7.0012.00", a two-decimal-point string Number() rejects as NaN. This
// returned 0 for it, priced() then called the row unpriced, and
// blendNearbyComps skipped a perfectly good saved deal outright. The audit
// counted the same row as priced, so a comp the audit said was fine never
// reached a customer's report and nothing anywhere reported a difference.
//
// "Undisclosed" and "Rate Upon Request" still carry no numeric run at all, so
// they still correctly read as no price.
//
// Commas are stripped inside the run, so "$1,250,000" is 1250000 and not 1.
// A range yields its LOW end, which is the conservative read for a figure that
// goes on to price a comp.
function moneyNumber(v) {
  const m = /[0-9][0-9,]*(?:[.][0-9]+)?/.exec(String(v == null ? "" : v));
  if (!m) return 0;
  const x = Number(m[0].replace(/,/g, ""));
  return Number.isFinite(x) && x > 0 ? x : 0;
}

function priced(row) {
  return moneyNumber(row && row.price_or_rate) > 0 || moneyNumber(row && row.price_per_sqft) > 0;
}

function salePsfOf(row) {
  const psf = moneyNumber(row && row.price_per_sqft);
  if (psf > 0) return psf;
  const p = moneyNumber(row && row.price_or_rate);
  const s = moneyNumber(row && row.size_sqft);
  if (p > 0 && s > 0) {
    const d = p / s;
    if (d >= 1 && d <= 100000) return d;
  }
  return 0;
}

// Ask ÷ living area, when both exist. `opts.subjectPsf` wins so a caller
// that already did the division (server.js has the typed size) does not
// re-parse. Missing data returns 0, never a guess.
function impliedSubjectPsf(report, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  if (Number(o.subjectPsf) > 0) return Number(o.subjectPsf);
  const ask = moneyNumber(report && report.subject_asking && report.subject_asking.price);
  const sf = moneyNumber(o.subjectSize) || moneyNumber(report && report.subject_size_sqft);
  if (ask > 0 && sf > 0) {
    const d = ask / sf;
    if (d >= 1 && d <= 100000) return d;
  }
  return 0;
}

function samePriceTier(extraPsf, subjectPsf) {
  if (!(extraPsf > 0) || !(subjectPsf > 0)) return true;
  return Math.abs(Math.log2(extraPsf / subjectPsf)) <= Math.log2(RESIDENTIAL_PRICE_TIER_RATIO);
}

// MANUFACTURED HOMES ARE THEIR OWN MARKET (2026-11-16). A mobile home in a park
// usually sells without the ground under it (the lot is rented), so its $/SF
// is a different figure from a house's: the corpus holds Boise manufactured
// homes at $61-$158/SF a mile from houses at $300-$600. Every one of the seven
// worst misses in the accuracy lab's hold-one-out run (+219% to +574%) was a
// manufactured home valued off houses, because the lab pools a whole market.
// The live search keeps them apart (no harvested report has ever mixed the
// two), so the place they meet in a customer's report is HERE: a 1-mile circle
// in west Boise holds both, and the price-tier test above only fires when the
// subject has an asking price, which an owner's valuation usually does not.
//
// Keeping each kind to its own peers, in the lab: median miss 16.7% -> 15.6%,
// mean 23.9% -> 21.7%, better on 64% of the 121 sales it moved, a narrower
// range catching the price slightly more often. The interval from resampling
// whole markets just touches zero, so this is principle the data leans
// toward, not a proven size of effect (corpus.md, "The accuracy lab").
//
// The address says it ("Trailer 20", "Spc 14", "Space 3"), or the words do.
// Not "Lot": a numbered lot is as often a land parcel ("W Neff St LOT 3"). On
// the 2026-11-15 corpus this marks exactly the eight manufactured homes among
// 260 residential rows, and nothing else.
const MANUFACTURED_WORDS_RE = /\b(manufactured|mobile[\s-]?homes?|single[\s-]?wides?|double[\s-]?wides?)\b/i;
const MANUFACTURED_UNIT_RE = /(?:^|[\s,#])(?:trailer|trlr|spc|space)\.?\s*#?\s*[a-z]?\d/i;

function isManufacturedHome(row) {
  if (!row || typeof row !== "object") return false;
  const address = String(row.address || "");
  return MANUFACTURED_UNIT_RE.test(address)
    || MANUFACTURED_WORDS_RE.test(address + " " + String(row.notes || ""));
}

// Which kind the SEARCH is pricing: true, false, or null when nothing says.
// The subject's own address wins ("6728 W Fairview Ave Trailer 51"); else most
// of the search's own comps decide, since the model picked them for this
// subject (a mobile home typed without its space number still comes back with
// mobile-home comps). No comps and a plain address is unknown, and unknown
// filters nothing, the same rule as a missing ask above.
function searchIsManufactured(report, subjectAddress) {
  if (isManufacturedHome({ address: subjectAddress })) return true;
  const own = (Array.isArray(report && report.comps) ? report.comps : [])
    .filter((c) => c && typeof c === "object");
  if (!own.length) return null;
  return own.filter(isManufacturedHome).length * 2 > own.length;
}

function lookbackCutoffFrac(months, now) {
  const d = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(d.getTime())) return null;
  const cutoff = new Date(d.getFullYear(), d.getMonth() - Number(months), 1);
  return cutoff.getFullYear() + (cutoff.getMonth() + 0.5) / 12;
}

function normAddr(s) {
  return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function toReportComp(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const out = {};
  for (const [col, key] of Object.entries(FIELD_MAP)) {
    const v = row[col];
    if (v === null || v === undefined || v === "") continue;
    // deal_date is mapped first; a row that also carries `date` may overwrite.
    out[key] = v;
  }
  if (!out.address) return null;
  if (row.verified === true || row.verified === "true") out.verified = true;
  out.from_corpus = true;
  return out;
}

function defaultKeyOf(c) {
  const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  return [norm(c && c.address), norm(c && (c.date || c.deal_date)), norm(c && c.price_or_rate)].join("|");
}

// The app's one sale test, turned around: anything not written as a lease is
// a sale, a blank transaction included (valuation.js, comp-gate.js).
function isLeaseRow(row) {
  return String((row && row.transaction) || "").toLowerCase().startsWith("lease");
}

// `opts.txFocus` is the search's own focus, "sales" or "leases" (2026-11-10).
// The blend used to add every saved deal of the type whatever was asked for:
// a leases-only report gained sales, whose $/SF then sat under its "$/SF/yr"
// column and gave a leases-only bulk row a sale value, and a sales-only
// report gained leases. "both", absent or anything else filters nothing.
function blendNearbyComps(report, rows, opts) {
  if (!report || typeof report !== "object" || Array.isArray(report)) return report;
  const o = opts && typeof opts === "object" ? opts : {};
  const subject = coordsFromReport(report) || parseCoords(o.subject) || null;
  if (!subject) return report;

  const parseDealDate = typeof o.parseDealDate === "function" ? o.parseDealDate : () => null;
  const keyOf = typeof o.keyOf === "function" ? o.keyOf : defaultKeyOf;
  const aggregateOf = typeof o.isAggregateAddress === "function" ? o.isAggregateAddress : isAggregateAddress;
  const cutoff = lookbackCutoffFrac(o.months, o.now);
  const subjectKey = normAddr(o.subjectAddress);
  const settled = Boolean(report.subject_last_sale && report.subject_last_sale.settled === 1);
  const subjectNames = [o.subjectAddress, report.subject_address_corrected]
    .filter((a) => typeof a === "string" && a.trim() !== "");
  const radius = Number.isFinite(Number(o.radiusMiles))
    ? Number(o.radiusMiles)
    : radiusMilesFor(o.propertyType, o.marketNote);
  const subjectPsf = o.propertyType === "Residential" ? impliedSubjectPsf(report, o) : 0;
  const manufactured = o.propertyType === "Residential" ? searchIsManufactured(report, o.subjectAddress) : null;
  const txFocus = o.txFocus === "sales" || o.txFocus === "leases" ? o.txFocus : null;
  // Read off the search's own comps, before any saved deal joins them.
  const salesAllowed = salesBlendAllowed(report, o.propertyType, o.thinOnly);

  const comps = Array.isArray(report.comps) ? report.comps : [];
  const seen = new Set(comps.map((c) => keyOf(c)));
  const extras = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue;
    if (txFocus && isLeaseRow(row) !== (txFocus === "leases")) continue;
    if (!salesAllowed && !isLeaseRow(row)) continue;
    if (!priced(row)) continue;
    if (aggregateOf(row.address)) continue;
    const d = parseDealDate(row.deal_date || row.date);
    if (d == null || cutoff == null || d < cutoff) continue;
    const ll = parseCoords(row);
    if (!ll) continue;
    const mi = milesBetween(subject, ll);
    if (!(mi <= radius)) continue;
    if (subjectKey && normAddr(row.address) === subjectKey) continue;
    // The subject's own SALE, saved under another spelling of its address
    // ("Rd" for "Road", a ZIP, the city the search corrected it to), on a
    // report whose own sale the server SETTLED (2026-11-27; valuation.js,
    // "The building's own sale"). There the search's copy was taken out of
    // the comps and the sale is weighed, or refused, by name, so the saved
    // copy blended back in would count it twice. A LEASE at the subject's
    // address stays: a suite let in the building is a real lease comp for it.
    // ONLY on a settled report. A house, land, a leases-only search and every
    // report cached before that date carry no stamp, nothing leans on their
    // sale, and they blend exactly as they always did: skipped for all of
    // them (for one day), a cached house report lost $150,000 off its High.
    if (settled && !isLeaseRow(row) && subjectNames.some((a) => sameBuilding(row.address, a, true))) continue;
    if (subjectPsf > 0 && !samePriceTier(salePsfOf(row), subjectPsf)) continue;
    if (manufactured !== null && isManufacturedHome(row) !== manufactured) continue;
    const shaped = toReportComp(row);
    if (!shaped) continue;
    const key = keyOf(shaped);
    if (seen.has(key)) continue;
    seen.add(key);
    shaped.distance_mi = Math.round(mi * 10) / 10;
    extras.push(shaped);
  }

  if (!extras.length) return report;
  return { ...report, comps: [...comps, ...extras], corpus_count: extras.length };
}

// Write `distance_mi` onto comps that already have coordinates, without
// mutating the caller's array (the cache object must stay clean). Comps that
// already carry a distance, or that have no point, are left alone. Missing
// data stays missing: that is what keeps an unplaced search comp's weight
// identical to yesterday's until the map locates it.
function attachCompDistances(report, subject) {
  if (!report || typeof report !== "object" || Array.isArray(report)) return report;
  const subj = coordsFromReport(report) || parseCoords(subject) || null;
  if (!subj) return report;
  const comps = Array.isArray(report.comps) ? report.comps : [];
  let changed = false;
  const next = comps.map((c) => {
    if (!c || typeof c !== "object") return c;
    if (c.distance_mi != null && c.distance_mi !== "") return c;
    const ll = parseCoords(c);
    if (!ll) return c;
    const mi = milesBetween(subj, ll);
    if (!(mi >= 0) || !Number.isFinite(mi)) return c;
    changed = true;
    return { ...c, distance_mi: Math.round(mi * 10) / 10 };
  });
  return changed ? { ...report, comps: next } : report;
}

module.exports = {
  blendNearbyComps,
  toReportComp,
  parseCoords,
  coordsFromReport,
  milesBetween,
  priced,
  lookbackCutoffFrac,
  RADIUS_MILES,
  RESIDENTIAL_RADIUS_MILES,
  RESIDENTIAL_PRICE_TIER_RATIO,
  radiusMilesFor,
  parseRadiusMiles,
  impliedSubjectPsf,
  samePriceTier,
  isManufacturedHome,
  searchIsManufactured,
  salePsfOf,
  FIELD_MAP,
  attachCompDistances,
  searchPricedSales,
  salesBlendAllowed,
  THIN_BELOW,
  THIN_ONLY_TYPES,
};
