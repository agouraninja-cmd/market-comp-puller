// ---------------------------------------------------------------------------
// Comp gating — which comps a visitor actually receives, and what stands in
// for the ones they don't.
//
// The rule this enforces: the itemized LIST is gated, the VALUATION is not.
// A free report shows 10 comps but its headline value range is computed from
// every comp the search found, because an inaccurate free number would cost
// more in credibility than the tier earns in subscriptions.
//
// That is why gateReport() returns two things: the visible comps in full, and
// a `locked_basis` array of anonymized rows carrying ONLY what the valuation
// arithmetic needs — $/SF, size, date, transaction, provenance tier. No
// address, no total price, no source URL, no notes, no coordinates. A basis
// row is a bar on a histogram: it cannot be resold, cited, or tied to a
// property. (Known and accepted tradeoff: $/SF x size implies a sale price.
// Without an address that figure is unattributable, and both fields are
// required for the free number to match the Pro number exactly — the whole
// point of shipping the basis at all.)
//
// Pure and dependency-free, like entitlements.js, so `npm test` can prove the
// gate holds without a database or a network.
// ---------------------------------------------------------------------------

const YEAR_MS = 365.25 * 24 * 3600 * 1000;

// ⚠ MIRRORS index.html's compWeight/TIER_WEIGHT/numericValue. The client
// still owns the valuation math (it must keep working offline on saved
// reports), so this is a second copy on purpose — and the two must agree, or
// a free user's range would differ from a Pro user's on identical comps.
// Change one, change the other, and run `npm test`.
// (broker_vault: a blended private comp, full weight — see valuation.js's
// comment for why the key has to exist at all.)
const TIER_WEIGHT = { verified: 1, user: 1, public_record: 1, listing: 0.85, news: 0.7, estimate: 0.5, broker_vault: 1 };
// ⚠ valuation.js's commercial listing weight (2026-12-03): a listing counts
// for half in an Industrial, Office or Retail report. Same body as there.
const COMMERCIAL_LISTING_WEIGHT = 0.5;
const COMMERCIAL_LISTING_TYPES = { Industrial: true, Office: true, Retail: true };
function tierWeightFor(tier, propType) {
    if (tier === "listing" && Object.prototype.hasOwnProperty.call(COMMERCIAL_LISTING_TYPES, propType)) {
      return COMMERCIAL_LISTING_WEIGHT;
    }
    return TIER_WEIGHT[tier];
  }

function numericValue(str) {
  if (str == null) return NaN;
  const m = String(str).replace(/,/g, "").match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : NaN;
}

function isVerified(c) {
  return c.verified === true || String(c.verified).toLowerCase() === "true";
}

function tierOf(c) {
  if (isVerified(c)) return "verified";
  return TIER_WEIGHT[c.source_type] ? c.source_type : null;
}

function isLease(c) {
  return String(c.transaction || "").toLowerCase().startsWith("lease");
}

// A sale comp's $/SF, with the same price/size fallback the client uses.
function salePsf(c) {
  const v = numericValue(c.price_per_sqft);
  if (v > 0) return v;
  const p = numericValue(c.price_or_rate), s = numericValue(c.size_sqft);
  if (p > 0 && s > 0) {
    const d = p / s;
    if (d >= 1 && d <= 100000) return d;
  }
  return NaN;
}

// ⚠ MIRRORS valuation.js compDateMs, body for body (its comment says what is
// read and why; test/comp-gate.test.js compares the two). The gate ranks by
// the same recency the hero weights by, so a date one copy reads and the
// other cannot would rank a comp the hero discounts as if it closed today.
function compDateMs(text) {
  const t = String(text == null ? "" : text).trim().toLowerCase();
  let m;
  if ((m = t.match(/^((?:19|20)\d{2})(?:-(\d{2})(?:-(\d{2}))?)?$/))) {
    const mo = m[2] ? Number(m[2]) : 1, day = m[3] ? Number(m[3]) : 1;
    const ms = Date.UTC(Number(m[1]), mo - 1, day);
    if (mo >= 1 && mo <= 12 && day >= 1 && new Date(ms).getUTCMonth() === mo - 1) return ms;
  }
  if ((m = t.match(/^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+((?:19|20)\d{2})$/))) {
    const mo = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 }[m[1].slice(0, 3)];
    return new Date(Number(m[2]), mo, 1).getTime();
  }
  if ((m = t.match(/^q([1-4])\s*((?:19|20)\d{2})$/))) {
    return new Date(Number(m[2]), Number(m[1]) * 3 - 2, 1).getTime();
  }
  if ((m = t.match(/^(\d{1,2})\/((?:19|20)\d{2})$/)) && Number(m[1]) >= 1 && Number(m[1]) <= 12) {
    return new Date(Number(m[2]), Number(m[1]) - 1, 1).getTime();
  }
  // A comp on the market: "Active" names no date, and "Listed Mar 2025" is
  // the month it was listed, read by the rules above. V8 read the second
  // that way only by guessing past the word, which no other engine is
  // bound to do: a comp one browser ages, another may weigh as undated.
  if (/^active\b/.test(t)) return NaN;
  if ((m = t.match(/^listed\s+(\S.*)$/))) return compDateMs(m[1]);
  return Date.parse(text);
}

function compAgeYears(c, asOfMs) {
  const d = compDateMs(c.date);
  if (isNaN(d)) return null;
  const yrs = (asOfMs - d) / YEAR_MS;
  return yrs > 0 ? Math.min(yrs, 5) : 0;
}

// Recency x size fit x distance x provenance, floored at 0.15. See the mirror
// warning above before editing. Vintage lives only in valuation.js (the gate
// does not have the subject's year). Distance uses `distance_mi` when present
// so a locked row can still pull by pocket without carrying coordinates.
// Residential uses a 2-mile half-life after the 1-mile free pass; CRE stays
// at 4. Must match valuation.js or the 4 shown comps would not be the 4 that
// moved a house report's number.
function distanceHalfLifeMiles(propType) {
  return propType === "Residential" ? 2 : 4;
}

// ⚠ MIRRORS valuation.js defaultFreePassMiles (and, through it,
// blend-corpus.js radiusMilesFor). The free pass decides which comps rank
// highest, so if the gate and the hero disagree the 4 comps a free visitor is
// shown stop being the 4 that moved the number.
function defaultFreePassMiles(propType) {
  return propType === "Residential" ? 1 : 10;
}

function priceTierFactor(compPsf, subjectPsf) {
  if (!(compPsf > 0) || !(subjectPsf > 0)) return 1;
  const octaves = Math.abs(Math.log2(compPsf / subjectPsf));
  if (octaves <= Math.log2(1.5)) return 1;
  return 0.15;
}

function compWeight(c, asOfMs, subjectSqft, opts) {
  const o = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
  const propType = typeof opts === "string" ? opts : o.propertyType;
  let w = 1;
  const age = compAgeYears(c, asOfMs);
  if (age !== null) w *= Math.pow(0.5, age / 2);
  const compSF = numericValue(c.size_sqft);
  if (subjectSqft > 0 && compSF > 0) {
    const octaves = Math.abs(Math.log2(compSF / subjectSqft));
    if (octaves > 1) w *= Math.pow(0.5, octaves - 1);
  }
  const mi = numericValue(c && c.distance_mi);
  const halfLife = distanceHalfLifeMiles(propType);
  const freePass = Number(o.radiusMiles) > 0 ? Number(o.radiusMiles) : defaultFreePassMiles(propType);
  if (mi >= 0 && Number.isFinite(mi) && mi > freePass) w *= Math.pow(0.5, (mi - freePass) / halfLife);
  if (propType === "Residential") w *= priceTierFactor(salePsf(c), o.subjectPsf);
  const tier = tierOf(c);
  if (tier && TIER_WEIGHT[tier] != null) w *= tierWeightFor(tier, propType);
  return Math.max(0.15, w);
}

/**
 * Choose which comps a limited visitor sees.
 *
 * Sales fill the free slots before leases. The headline valuation is computed
 * from sale comps only (lease $/SF/yr is a different unit), so a free report
 * showing four leases under a sales-derived number would look like it was
 * making the number up. Leases only fill slots sales cannot.
 *
 * Within each group, best-first by compWeight — the same ranking the
 * valuation already trusts, so "the 4 shown" are the 4 that moved the number
 * most, not the first 4 the model happened to name.
 */
function selectVisible(comps, limit, { asOfMs = Date.now(), subjectSqft = 0, propertyType, radiusMiles, subjectPsf } = {}) {
  const all = Array.isArray(comps) ? comps.slice() : [];
  if (!Number.isFinite(limit) || limit >= all.length) return { visible: all, locked: [] };
  if (limit <= 0) return { visible: [], locked: all };

  // Stable: index breaks weight ties so the same report always gates the same
  // way (a cached report re-gated on a later request must not reshuffle).
  const scored = all.map((c, i) => ({
    c, i, w: compWeight(c, asOfMs, subjectSqft, { propertyType, radiusMiles, subjectPsf }), lease: isLease(c),
  }));
  // Distance breaks a weight tie before index does. Inside the free pass every
  // comp weighs the same by design, so without this the slot would go to
  // whichever one the model happened to list first — and once the CRE free
  // pass moved out to 10 miles, that started meaning a 9-mile comp could beat
  // an identical one across the street. Only applied when both comps carry a
  // distance: a comp the map has not placed is neutral here, never penalized,
  // and falls through to index exactly as before.
  const byRank = (a, b) => {
    if (b.w !== a.w) return b.w - a.w;
    const da = numericValue(a.c && a.c.distance_mi), db = numericValue(b.c && b.c.distance_mi);
    if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db;
    return a.i - b.i;
  };
  const sales = scored.filter((x) => !x.lease).sort(byRank);
  const leases = scored.filter((x) => x.lease).sort(byRank);

  const picked = sales.concat(leases).slice(0, limit);
  const pickedSet = new Set(picked.map((x) => x.i));
  return {
    // Report order is preserved for whatever the visitor does see — the table
    // sorts itself client-side, and renumbering would confuse saved reports.
    visible: all.filter((_, i) => pickedSet.has(i)),
    locked: all.filter((_, i) => !pickedSet.has(i)),
  };
}

// The anonymized stand-in for a locked comp: the arithmetic, nothing else.
// Explicitly an allow-list — a new per-type comp field must be added here
// deliberately, never inherited by a spread.
function basisRow(c) {
  const row = {
    date: c.date || "",
    transaction: c.transaction || "",
    size_sqft: c.size_sqft || "",
    source_type: c.source_type || "",
  };
  const psf = salePsf(c);
  // Precomputed so a basis row never needs price_or_rate (the sale price is
  // the one figure that must not travel).
  if (psf > 0) row.price_per_sqft = String(Math.round(psf));
  if (isVerified(c)) row.verified = true;
  // Multifamily and Land are quoted per unit / per acre, and the hero's
  // cross-check reads these off the comps. Both are already per-something
  // figures, so they carry no more than $/SF does.
  if (c.price_per_unit) row.price_per_unit = c.price_per_unit;
  if (c.price_per_acre) row.price_per_acre = c.price_per_acre;
  // Vintage weighting in valuation.js needs the year on locked comps too,
  // or a free report's range would ignore vintage while a Pro one applied
  // it — the exact desync locked_basis exists to prevent. A year is not
  // identifying.
  if (c.year_built) row.year_built = c.year_built;
  // Construction type, for the same reason: valuation.js down-weights a comp
  // built differently from the subject, and one word out of six is no more
  // identifying than a year.
  if (c.construction) row.construction = c.construction;
  // Cap rate (2026-11-23): a net-leased subject is valued on the comps' cap
  // rates (valuation.js capRateBand), so a free report's range needs the
  // locked comps' rates or it is a different range from Pro's. A rate names
  // no building, and with $/SF and the size already here it adds no figure a
  // reader could not otherwise have.
  if (c.cap_rate) row.cap_rate = c.cap_rate;
  // Distance, not coordinates: a mile figure cannot be reverse-geocoded to a
  // building, and without it a locked far-away sale would pull the free
  // range the same as a next-door one while a Pro report down-weighted it.
  const mi = numericValue(c.distance_mi);
  if (mi >= 0 && Number.isFinite(mi)) row.distance_mi = Math.round(mi * 10) / 10;
  return row;
}

/**
 * Apply an entitlement to a finished report.
 *
 * Returns a NEW report object — the caller's copy (the one that gets cached
 * and harvested) must stay complete. Gating is a serialization-time concern:
 * the cache stores full reports so one cached search can serve free and Pro
 * visitors alike.
 *
 * @param {object} report  a parsed report ({ comps, ... })
 * @param {object} ent     from getEntitlements()
 */
function gateReport(report, ent, { asOfMs = Date.now(), subjectSqft = 0, propertyType, radiusMiles, subjectPsf } = {}) {
  if (!report || !Array.isArray(report.comps)) return report;
  const limit = !ent || ent.maxComps === "all" ? Infinity : Number(ent.maxComps);
  if (!Number.isFinite(limit) || limit >= report.comps.length) {
    return { ...report, locked_count: 0 };
  }
  const { visible, locked } = selectVisible(report.comps, limit, {
    asOfMs, subjectSqft, propertyType, radiusMiles, subjectPsf,
  });
  return {
    ...report,
    comps: visible,
    // The count is the conversion driver — "14 more comparables available
    // with Pro" only works if we say the number out loud.
    locked_count: locked.length,
    locked_basis: locked.map(basisRow),
  };
}

module.exports = { gateReport, selectVisible, basisRow, compWeight, compDateMs, salePsf, numericValue, TIER_WEIGHT, tierWeightFor, distanceHalfLifeMiles };
