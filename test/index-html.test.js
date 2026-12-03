// index.html has no build step and no bundler, so its one big inline
// <script> block IS the entire front end: search, modals, results
// rendering, exports. Nothing in `npm test` ever parses it, and
// `node --check` cannot read an HTML file -- so today this script has zero
// syntax coverage of any kind.
//
// The failure mode is severe and silent. Per CLAUDE.md's Restart rule, that
// script's very first statement destructures the global VALUATION, so a
// syntax error anywhere in the block throws immediately and aborts the
// whole front end -- no search form, no modals, no report rendering --
// while the page still serves its HTML and CSS untouched. It LOOKS fine and
// does nothing. Upcoming work rewrites large parts of this script, so it
// needs a net.
//
// This follows the precedent in test/vault-page.test.js, which compiles the
// browser JS vault-page.js emits, for the same class of reason: a template
// that builds JavaScript as a string has no compiler watching it until
// something actually parses the output.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const HTML_PATH = path.join(__dirname, "..", "index.html");
const html = fs.readFileSync(HTML_PATH, "utf8");

// A `type` attribute value that is still executable JavaScript. Absence of
// a type attribute ALSO means JavaScript (the HTML default), which is
// handled separately below -- an omitted attribute is not the same as an
// empty string.
const JS_TYPE = /^\s*(text\/javascript|application\/javascript|module)\s*$/i;

// Pulls every <script>...</script> block out of index.html, keeping the raw
// attribute string (so callers can filter on src/type) and an approximate
// starting line number, good enough to find the block by eye in a failure
// message without pretending to be exact.
function extractScriptBlocks(source) {
  const blocks = [];
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(source)) !== null) {
    blocks.push({
      attrs: m[1],
      body: m[2],
      line: source.slice(0, m.index).split("\n").length,
    });
  }
  return blocks;
}

// Real, executable inline JS only. A <script src=...> tag (valuation.js,
// html2canvas, leaflet) has no body here to parse -- it is a reference to a
// separate file. A non-JS `type` (application/ld+json and the like) is data
// a JS parser is SUPPOSED to reject; feeding it to vm.Script would either
// fail this test for the wrong reason or, worse, get "fixed" by someone
// rewriting JSON as JavaScript to make a red test go green.
function isRealJsBlock(block) {
  if (/\bsrc\s*=/i.test(block.attrs)) return false;
  const typeMatch = block.attrs.match(/\btype\s*=\s*["']([^"']*)["']/i);
  if (typeMatch && !JS_TYPE.test(typeMatch[1])) return false;
  if (!block.body.trim()) return false;
  return true;
}

test("index.html has at least one real inline script block to check", () => {
  // A future edit to index.html's <script> tags (a new src, a stray type
  // attribute) could accidentally filter every block out, and a loop over
  // zero blocks below would pass having checked nothing -- a green test
  // that verifies nothing is worse than no test, so that has its own guard.
  const real = extractScriptBlocks(html).filter(isRealJsBlock);
  assert.ok(
    real.length > 0,
    "found zero real inline <script> blocks in index.html; the extraction filter is probably wrong"
  );
});

test("index.html's inline script blocks parse as valid JavaScript", () => {
  const real = extractScriptBlocks(html).filter(isRealJsBlock);
  for (const block of real) {
    try {
      // Parsing only, never running: new vm.Script compiles without
      // executing, so this needs none of document/window/localStorage,
      // which this Node process does not have.
      new vm.Script(block.body, { filename: "index.html" });
    } catch (err) {
      assert.fail(
        "index.html's inline <script> starting near line " + block.line +
        " failed to parse: " + err.message
      );
    }
  }
});

// --- unitDesignatorOf -------------------------------------------------------
//
// One regex now gates BOTH machine claims about a specific building: the
// footprint size estimate that the value hero multiplies, and the map popup
// photo. It exists because "6728 W Fairview Ave Trailer 51" geocodes to a
// mobile home park's entrance, where 38 footprints share the street number —
// on 2026-08-13 that report valued a $52,000 trailer at $795,000 off a bike
// shop's 10,064 sq ft footprint and showed the shop's photo.
//
// It is the kind of rule that gets "simplified" later, and both failure
// directions are silent: loosened, a wrong building's square footage becomes a
// dollar figure again; tightened, ordinary addresses quietly lose their size
// estimate and their photo. Hence a real behavioural test rather than trusting
// the parse check above.
//
// The definition is lifted out of index.html and compiled on its own, the same
// technique test/vault-page.test.js uses on the vault's emitted script: it is
// the only way to reach a function that lives inside a DOM-dependent block.
function loadUnitDesignatorOf() {
  const src = html.match(/var UNIT_KEYWORDS = [\s\S]*?function unitDesignatorOf\(address\) \{[\s\S]*?\n  \}/);
  assert.ok(src, "could not find unitDesignatorOf in index.html — was it renamed or moved?");
  const ctx = vm.createContext({});
  new vm.Script(src[0] + "\n;this.fn = unitDesignatorOf;", { filename: "index.html" }).runInContext(ctx);
  return ctx.fn;
}

test("unitDesignatorOf spots an address that names one unit of a site", () => {
  const unitOf = loadUnitDesignatorOf();
  for (const addr of [
    "6728 W Fairview Ave Trailer 51, Boise, ID 83704",   // the real report
    "7701 W Ustick Rd Trailer 100, Boise, ID 83704",     // and one of its comps
    "1234 Main St Apt 3B, Denver, CO",
    "1234 Main St #45, Denver, CO",
    "500 Market St Ste 200, San Francisco, CA",
    "42 Oak Blvd SPC 12, Mesa, AZ",
    "9 Pine Dr Unit A, Boise, ID",       // bare-letter unit ids still count
    "700 5th Ave Bldg B, Seattle, WA",
  ]) {
    assert.ok(unitOf(addr), `should have found a unit designator in: ${addr}`);
  }
});

test("unitDesignatorOf leaves whole-property addresses alone", () => {
  const unitOf = loadUnitDesignatorOf();
  for (const addr of [
    "6728 W Fairview Ave, Boise, ID 83704",   // the same park, addressed as a whole
    "1210 N 17th St, Boise, ID 83702",
    "1500 W Bethany Home Rd, Phoenix, AZ",
    "One Wilshire Blvd, Los Angeles, CA",     // no house number at all
    // A bare trailing number is a typo far more often than a space number, and
    // this rule returns a refusal, so it must not claim one.
    "6728 W Fairview Ave 51, Boise, ID",
  ]) {
    assert.equal(unitOf(addr), null, `should NOT have found a unit designator in: ${addr}`);
  }
});

test("unitDesignatorOf does not read the vocabulary out of ordinary street names", () => {
  // Every one of these contains a keyword followed by one or two letters, which
  // an earlier pass matched: "Roomy" as room + y, "Lotus" as lot + us,
  // "United" as unit + ed, and "Ste Genevieve" as suite "Genevieve". Each false
  // positive silently costs that address its size estimate and its photo
  // forever, which is why the bare-letter form requires a separator.
  const unitOf = loadUnitDesignatorOf();
  for (const addr of [
    "100 Roomy Lane, Austin, TX",
    "44 Lotus Lane, Sacramento, CA",
    "1200 United Nations Plaza, New York, NY",
    "123 Ste Genevieve Ave, St Louis, MO",
    "455 Floor Street, Toronto, ON",
    "9 Spaces Rd, Reno, NV",
    "1 Apartments Way, Tulsa, OK",
  ]) {
    assert.equal(unitOf(addr), null, `street name misread as a unit designator: ${addr}`);
  }
});

// ----------------------------------------------------------------------------
// Static comp map — the raster that carries the map into the PDF and the PNG.
// Spec: docs/superpowers/specs/2026-08-13-static-comp-map-design.md
// ----------------------------------------------------------------------------

// Same technique as loadUnitDesignatorOf above: the projection and the
// zoom-fit are pure math sitting inside a DOM-dependent block, and they are
// the half of this feature that fails silently. A wrong fit does not throw —
// it prints a map with pins off the edge, or one rooftop filling the frame.
function loadSmapFit() {
  const src = html.match(/const SMAP_W = [\s\S]*?function smapFit\(pts\) \{[\s\S]*?\n  \}/);
  assert.ok(src, "could not find smapFit in index.html — was it renamed or moved?");
  const ctx = vm.createContext({ window: {}, setTimeout });
  new vm.Script(src[0] + "\n;this.fit = smapFit; this.project = smapProject;" +
    "\n;this.W = SMAP_W; this.H = SMAP_H; this.PAD = SMAP_PAD; this.MAXZ = SMAP_MAX_Z;",
    { filename: "index.html" }).runInContext(ctx);
  return ctx;
}

// Where each pin lands inside the frame, given a fit — the same arithmetic
// drawStaticMap does (project at the chosen zoom, offset by the crop origin).
function placePins(s, pts, fit) {
  const ox = fit.cx - s.W / 2, oy = fit.cy - s.H / 2;
  return pts.map((p) => {
    const q = s.project(p.lat, p.lng, fit.z);
    return { x: q.x - ox, y: q.y - oy };
  });
}

test("the static map's zoom fit keeps every pin inside the frame", () => {
  const s = loadSmapFit();
  const sets = [
    // A tight downtown set, a few blocks apart.
    [{ lat: 43.6150, lng: -116.2023 }, { lat: 43.6178, lng: -116.1994 }, { lat: 43.6121, lng: -116.2065 }],
    // A metro-wide set: Boise out to Meridian and Nampa.
    [{ lat: 43.6150, lng: -116.2023 }, { lat: 43.6121, lng: -116.3915 }, { lat: 43.5407, lng: -116.5635 }],
    // A rural wide-radius report, most of a state apart.
    [{ lat: 43.6150, lng: -116.2023 }, { lat: 47.6588, lng: -117.4260 }],
    // Coast to coast: the zoom has to keep falling until it fits.
    [{ lat: 40.7128, lng: -74.0060 }, { lat: 34.0522, lng: -118.2437 }],
  ];
  for (const pts of sets) {
    const fit = s.fit(pts);
    assert.ok(fit, `no zoom fit found for ${JSON.stringify(pts)}`);
    assert.ok(fit.z >= 1 && fit.z <= s.MAXZ, `zoom ${fit.z} out of range`);
    for (const at of placePins(s, pts, fit)) {
      assert.ok(at.x >= s.PAD - 1 && at.x <= s.W - s.PAD + 1,
        `pin at x=${at.x} escapes the padded frame (width ${s.W})`);
      assert.ok(at.y >= s.PAD - 1 && at.y <= s.H - s.PAD + 1,
        `pin at y=${at.y} escapes the padded frame (height ${s.H})`);
    }
  }
});

test("the static map picks the tightest zoom that still fits, and caps it", () => {
  const s = loadSmapFit();
  // A single pin spans nothing, so nothing forces a zoom out. It must stop at
  // the cap rather than running to maximum: one comp on its own should print
  // as a property in its neighbourhood, not as a rooftop filling the page.
  assert.equal(s.fit([{ lat: 43.6150, lng: -116.2023 }]).z, s.MAXZ);
  // And a wider set must genuinely zoom out rather than clipping.
  const near = s.fit([{ lat: 43.6150, lng: -116.2023 }, { lat: 43.6178, lng: -116.1994 }]).z;
  const far = s.fit([{ lat: 43.6150, lng: -116.2023 }, { lat: 43.5407, lng: -116.5635 }]).z;
  assert.ok(far < near, `a wider comp set must zoom out (near ${near}, far ${far})`);
});

test("the static map is built from exportableComps, never includedComps", () => {
  // THE rule of this feature. A broker's private vault comp is kept out of
  // every file the app produces, and a pin is that comp's location — the same
  // leak in a form nobody would think to check, because the table above it
  // would correctly be missing the row.
  const fn = html.match(/function staticMapPoints\(\)[\s\S]{0,900}?\n  \}/);
  assert.ok(fn, "index.html must define staticMapPoints()");
  assert.match(fn[0], /exportableComps\(\)/);
  assert.ok(!/includedComps\(\)/.test(fn[0]),
    "staticMapPoints must not read includedComps() — that is how a private comp reaches an export");
});

test("static map tiles are requested in CORS mode, before the src is set", () => {
  // The whole no-taint argument rests on this: a host answering without CORS
  // headers must fail the LOAD rather than return a bitmap that poisons the
  // canvas and makes toDataURL throw. Setting crossOrigin after src is the
  // classic way to lose that, and it fails silently on hosts that do send the
  // headers — which is all of them, until one does not.
  const fn = html.match(/function smapTile\(url, deadline\)[\s\S]{0,800}?\n  \}/);
  assert.ok(fn, "index.html must define smapTile()");
  const co = fn[0].indexOf("crossOrigin");
  const src = fn[0].indexOf("img.src");
  assert.ok(co !== -1 && src !== -1, "smapTile must set both crossOrigin and src");
  assert.ok(co < src, "crossOrigin must be set BEFORE src or the tile loads tainted");
});

test("the collapsed approaches stay collapsed on a phone, and open on paper", () => {
  // The approaches that produced no figure hide behind a toggle, and the
  // whole thing was silently inert under 560px: the phone treatment sets
  // `.ap-stmt tbody { display: block }` at (0,1,1), which out-specifies
  // Tailwind's `.hidden` at (0,1,0), so the rows rendered anyway while a
  // desktop looked perfectly correct. Measured at 375px before this line
  // existed. Same trap as .deck.hide in vault-page.js and the
  // `.hdr nav [hidden]` line in ACCOUNT_NAV_CSS, which is why it is pinned
  // rather than trusted to survive the next tidy-up.
  assert.match(html, /\.ap-stmt tbody\.hidden \{ display: none; \}/,
    "without this the toggle does nothing on any screen under 560px");
  // An export is the copy that gets forwarded, so it carries every approach
  // whether it ran or not. Two separate reveals because html2canvas ignores
  // @media print, exactly as #ownerTrustHow already documents.
  assert.match(html, /#apOff \{ display: table-row-group !important; \}/);
  const onclone = html.match(/onclone: \(doc\) => \{[\s\S]*?doc\.head\.appendChild\(s\)/);
  assert.ok(onclone, "downloadImage's onclone must still exist");
  assert.match(onclone[0], /#apOff \{ display: table-row-group !important; \}/,
    "the PNG must not be the one copy of the report that hides the unrun approaches");
  // The control itself is navigation, not report content, in both exports.
  assert.match(html, /toggleRow\.className = "no-print no-capture ap-toggle"/);
});

test("print unhides the map card only for a ready, unhidden raster", () => {
  // Three ways this goes wrong and prints something worse than the missing map
  // it replaces: unhiding the card with no raster (an empty box under a
  // caption), leaving Leaflet's own pane visible next to the raster, and
  // printing last report's raster inside a card the current report hid for
  // having no coordinates.
  assert.match(html, /#mapCard \{ display: none !important; \}/);
  assert.match(html, /#mapCard\.map-static-ready:not\(\.hidden\) \{ display: block !important; \}/);
  assert.match(html, /#mapCard\.map-static-ready:not\(\.hidden\) #compMap \{ display: none !important; \}/);
  // The raster itself is print-only, so it can never show up on screen.
  assert.match(html, /<img id="mapStatic" class="print-only"/);
});

test("the PNG export swaps the Leaflet pane for the raster, and falls back to dropping the card", () => {
  const fn = html.match(/async function downloadImage\(\)[\s\S]{0,5000}?\n  \}/);
  assert.ok(fn, "index.html must define downloadImage()");
  // Awaited, not raced: the raster has to exist before html2canvas walks the
  // DOM looking for it.
  assert.match(fn[0], /await ensureStaticMap\(\)/);
  assert.match(fn[0], /staticReady \? el\.id === "compMap" : el\.id === "mapCard"/);
  // .print-only is display:none on screen and html2canvas honours the screen
  // stylesheet, so the clone has to reveal it or the capture shows an empty card.
  assert.match(fn[0], /getElementById\("mapStatic"\)[\s\S]{0,120}display = "block"/);
});

test("renderMap retires a raster that no longer matches its pins", () => {
  // The seconds between a new report painting and its geocodes settling are a
  // window where the previous report's raster is still marked ready. Ctrl+P in
  // that window would print the old map above the new table — worse than
  // printing none, because it looks right. Invalidation therefore happens at
  // the TOP of renderMap, not at the settle that builds the replacement.
  // Just the head of the function: the call has to be up here, not buried in
  // the settle block at the bottom.
  const fn = html.match(/function renderMap\(parsed, meta, isRetry\) \{[\s\S]{0,500}/);
  assert.ok(fn, "index.html must define renderMap()");
  assert.match(fn[0], /invalidateStaticMap\(\)/);

  const inv = html.match(/function invalidateStaticMap\(\)[\s\S]{0,700}?\n  \}/);
  assert.ok(inv, "index.html must define invalidateStaticMap()");
  // Keyed, not unconditional: a theme toggle re-renders the same pins, and
  // dropping the raster there would refetch every tile for no change (the
  // raster is always light, so the theme cannot alter it).
  assert.match(inv[0], /staticMapKeyFor\(staticMapPoints\(\)\) === staticMapKey/);
  assert.match(inv[0], /classList\.remove\("map-static-ready"\)/);
});

test("the print button waits for the raster", () => {
  const handler = html.match(/getElementById\("printBtn"\)\.addEventListener[\s\S]{0,600}?\}\)\);/);
  assert.ok(handler, "index.html must wire the print button");
  const wait = handler[0].indexOf("await ensureStaticMap()");
  const print = handler[0].indexOf("window.print()");
  assert.ok(wait !== -1, "the print button must await the raster");
  assert.ok(wait < print, "the raster must be awaited BEFORE the print dialog opens");
});

// ----------------------------------------------------------------------------
// Map pin popups — Street View is the photo. The aerial roof is a
// different tree, swapped in only after a 404. Hover waits until the
// JPEG has settled so the first paint is already the facade.
// ----------------------------------------------------------------------------

test("map pin popups show Street View without stacking the aerial underneath", () => {
  const fn = html.match(/const svPhoto = \(marker, zoom, address\) => \{[\s\S]*?\n    \};\n    \/\/ Popups must never/);
  assert.ok(fn, "index.html must define svPhoto()");
  assert.match(fn[0], /popupPhotoLL\(marker, address\)/);
  assert.match(fn[0], /streetViewThumb\(snapped,/);
  assert.match(fn[0], /aerialThumb\(snapped,/);
  assert.match(fn[0], /marker\._svStatus === "fail"/);
  assert.match(fn[0], /streetviewEnabled/);
  // The two photos must not share a tree — that is what flashed bird's-eye.
  assert.doesNotMatch(fn[0], /overlay/);
  assert.doesNotMatch(fn[0], /cn-sv-fallback/);
  assert.doesNotMatch(fn[0], /opacity:0/);
});

test("streetViewThumb has no Esri tiles, and a 404 swaps in aerialThumb", () => {
  const fn = html.match(/function streetViewThumb\([\s\S]*?\n  function cnAerialFallback/);
  assert.ok(fn, "index.html must define streetViewThumb()");
  assert.match(fn[0], /streetViewSrc\(ll\)/);
  assert.match(fn[0], /cnAerialFallback\(this\)/);
  assert.match(fn[0], /&copy; Google/);
  assert.doesNotMatch(fn[0], /arcgisonline|World_Imagery|&copy; Esri/);
  assert.match(html, /function cnAerialFallback\(img\) \{[\s\S]*?aerialThumb\(/);
});

test("popupPhotoLL refuses a pin that cannot honestly show a building", () => {
  const fn = html.match(/function popupPhotoLL\(marker, address\) \{[\s\S]*?\n  \}\n  function streetViewSrc/);
  assert.ok(fn, "index.html must define popupPhotoLL()");
  assert.match(fn[0], /marker && marker\._bldgLL/);
  assert.match(fn[0], /marker\._geoOk !== true/);
  assert.match(fn[0], /unitDesignatorOf\(address\)/);
});

test("map pin hover opens in 60ms and closes in 80ms", () => {
  const fn = html.match(/const wireHoverPreview = \(m\) => \{[\s\S]*?\n    \};\n    const addSubjMarker/);
  assert.ok(fn, "index.html must define wireHoverPreview()");
  assert.match(fn[0], /setTimeout\([\s\S]*?,\s*60\)/);
  assert.match(fn[0], /streetViewStatus/);
  assert.match(fn[0], /m\.openPopup\(\)/);
  assert.match(fn[0], /setTimeout\(\(\) => m\.closePopup\(\), 80\)/);
  assert.doesNotMatch(fn[0], /setTimeout\(\(\) => m\.openPopup\(\), 120\)/);
  assert.doesNotMatch(fn[0], /setTimeout\(\(\) => m\.closePopup\(\), 320\)/);
  // Opening before the JPEG settles is what flashed the roof.
  assert.doesNotMatch(fn[0], /setTimeout\(\(\) => m\.openPopup\(\), 60\)/);
});

test("Leaflet popup fade is disabled so hover close is the timer, not a 200ms fade", () => {
  assert.match(html, /\.leaflet-fade-anim \.leaflet-popup \{ transition: none; opacity: 1 \}/);
});

test("aerial popup tiles are prefetched after the building snap", () => {
  assert.match(html, /function prefetchAerialThumbs\(markers\)/);
  assert.match(html, /function aerialTileSpec\(/);
  const snap = html.match(/snapMarkersToBuildings\(allMarkers\(\)\)[\s\S]{0,400}/);
  assert.ok(snap, "renderMap must call snapMarkersToBuildings");
  assert.match(snap[0], /prefetchAerialThumbs\(allMarkers\(\)\)/);
});

test("Street View is prefetched for photo-eligible pins so hover is the facade", () => {
  const prefetch = html.match(/function prefetchStreetViewThumbs\(markers\) \{[\s\S]*?\n  \}/);
  assert.ok(prefetch, "index.html must define prefetchStreetViewThumbs()");
  assert.match(prefetch[0], /streetviewEnabled/);
  assert.match(prefetch[0], /popupPhotoLL\(m, m\._addr\)/);
  assert.match(prefetch[0], /streetViewStatus\(ll\)/);
  assert.match(html, /function streetViewSrc\(ll\) \{[\s\S]*?\/api\/streetview\?lat=/);
  assert.match(html, /function streetViewStatus\(ll\)/);
  const snap = html.match(/snapMarkersToBuildings\(allMarkers\(\)\)[\s\S]{0,400}/);
  assert.ok(snap, "renderMap must call snapMarkersToBuildings");
  assert.match(snap[0], /prefetchStreetViewThumbs\(allMarkers\(\)\)/);
});

test("landing address handoff fills #address from sessionStorage and drops the key", () => {
  // File search, not a browser. The landing cannot reach this script;
  // this only proves the app side of the handoff is actually wired.
  // Anchored on the READ, not on the first mention of the key. The shared
  // report card writes the same key on its way into signup, so a plain
  // first-occurrence match lands on the writer and proves nothing about the
  // handoff this test exists to pin.
  const boot = html.match(/getItem\("pendingLandingAddress\.v1"\)[\s\S]{0,900}/);
  assert.ok(boot, "index.html must read pendingLandingAddress.v1");
  assert.match(boot[0], /getElementById\("address"\)/);
  assert.match(boot[0], /removeItem\(["']pendingLandingAddress\.v1["']\)/);
  assert.ok(
    !/compForm\.submit|requestSubmit|#compForm/.test(boot[0]),
    "filling the box is the whole handoff; do not auto-run a search"
  );
});

test("hero draws county assessment as a cross-check, never a headline", () => {
  assert.match(html, /const assessedApproachEntry = /);
  assert.match(html, /label: "County assessment"/);
  assert.match(html, /Counties often lag the market/);
  assert.match(html, /outlierOf\(assessedNum/);
  assert.match(html, /withAssessed\(/);
  assert.match(html, /County assessed value/);
  assert.match(html, /e\.href && \/\^https\?:\\\/\\\//);
  assert.ok(!/innerHTML/.test(html.match(/const renderApproaches = [\s\S]*?const costApproachEntry/)[0]),
    "renderApproaches must keep using DOM nodes, not innerHTML, when adding the Source link");
  const hero = html.match(/function renderOwnerHero[\s\S]*?card\.classList\.remove\("hidden"\)/);
  assert.ok(hero, "could not bound renderOwnerHero");
  assert.equal(/lowEl\.textContent = assessed|animateValue\(midEl, assessed/.test(hero[0]), false,
    "assessed value must never be written into Low/Likely/High");
});

test("the hero has a listing line so an ask the size lookup already saw cannot stay invisible", () => {
  // The 2026-08-13 Austin Rosedale report looked up 2,752 SF from the listing
  // and never mentioned the $1,250,000 ask sitting next to it.
  assert.match(html, /id="ownerAsking"/);
  assert.match(html, /function renderSubjectAsking\(/);
  assert.match(html, /function askingRangeFrom\(/);
  assert.match(html, /Currently listed at/);
  assert.match(html, /askFit\(/);
  assert.match(html, /a cheaper pocket than this property/);
  assert.equal(/The ask may be ambitious relative to these comps/.test(html), false,
    "an estimate below the ask is the cheaper-pocket failure, not an ambitious list price");
});

test("Residential reports compare list price to Low/Likely/High without a typed Refine size", () => {
  // The CRE comparison card hid itself unless BOTH a size and a price were
  // typed. A house buyer who pasted a Zillow address never filled Refine, and
  // the useful question is ask vs this estimate, not $/SF vs market avg.
  assert.match(html, /function renderResidentialAskComparison\(/);
  const fn = html.match(/function renderResidentialAskComparison\(parsed, card\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, "could not bound renderResidentialAskComparison");
  assert.match(fn[0], /askingRangeFrom\(parsed\)/);
  assert.match(fn[0], /lastValuation/);
  assert.match(fn[0], /askFit\(/);
  assert.equal(/subjectRangeFromMeta\("size"\)/.test(fn[0]), false,
    "the house-buyer card is dollars vs dollars; a missing Refine size must not hide it");
  const gate = html.match(/function renderComparison\(parsed\) \{[\s\S]{0,400}/);
  assert.ok(gate, "could not bound renderComparison");
  assert.match(gate[0], /currentMeta\.type === "Residential"/);
  assert.match(gate[0], /renderResidentialAskComparison/);
});

test("the house hero passes Residential into the valuation so far comps count less", () => {
  const hero = html.match(/function renderOwnerHero[\s\S]*?card\.classList\.remove\("hidden"\)/);
  assert.ok(hero, "could not bound renderOwnerHero");
  assert.match(hero[0], /\.\.\.weightOpts\(meta, parsed\)/,
    "without weightOpts the house report would ignore the market-note radius and the asking $/SF");
  assert.match(html, /function weightOpts\(/);
  assert.match(html, /parseRadiusMiles\(meta && meta\.note\)/);
});

test("Residential size label is Living area, and the CRE toolkit stays behind Refine", () => {
  assert.match(html, /Residential: "Living area \(SF\)"/);
  assert.equal(/Residential: "Property size \(SF\)"/.test(html), false,
    "the 2026-07-27 spec's Living area label is the live one");
  const cluster = html.match(/function renderAnalysisCluster\(parsed, meta, resetAssumptions\) \{[\s\S]*?\n  \}/);
  assert.ok(cluster, "could not bound renderAnalysisCluster");
  assert.match(cluster[0], /hideResiToolkit/);
  assert.match(cluster[0], /type === "Residential" && !hasNoi/);
  assert.match(cluster[0], /reportTabs[\s\S]{0,80}hidden/);
});

test("a house report's CTA says talk to a local agent and still stores source bov", () => {
  const src = html.match(/function bovCopy\(meta\) \{[\s\S]*?\n  \}/);
  assert.ok(src, "could not find bovCopy in index.html — was it renamed or moved?");
  const ctx = vm.createContext({});
  new vm.Script(src[0] + "\n;this.fn = bovCopy;", { filename: "index.html" }).runInContext(ctx);
  const house = ctx.fn({ type: "Residential" });
  const warehouse = ctx.fn({ type: "Industrial" });
  assert.equal(house.button, "Talk to a local agent");
  assert.match(house.helper, /not a brokerage/);
  assert.equal(warehouse.button, "Get a free Broker Opinion of Value");
  assert.match(html, /openLeadModal\("bov"\)/,
    "the click still stores source bov; only the label changed");
  assert.match(html, /id="ownerYearBuilt"/);
  assert.match(html, /function renderSubjectYearBuilt\(/);
  assert.match(html, /renderSubjectYearBuilt\(parsed, meta\)/);
});

test("Residential comps table drops tenancy and keeps year built", () => {
  const start = html.indexOf("  const BASE_COLUMNS = [");
  const fn = html.indexOf("  function columnsForType(type, txFocus) {", start);
  const end = html.indexOf("\n  }", fn);
  assert.ok(start >= 0 && fn > start && end > fn, "could not bound columnsForType");
  const src = html.slice(start, end + 4);
  const ctx = vm.createContext({});
  new vm.Script(src + "\n;this.columnsForType = columnsForType;", { filename: "index.html" }).runInContext(ctx);
  const house = ctx.columnsForType("Residential").map((c) => c.key);
  assert.equal(house.includes("tenancy"), false,
    "tenancy is a CRE occupancy column; on a house report it was a wide gap before Year Built");
  assert.ok(house.includes("year_built"));
  assert.ok(house.includes("beds_baths"));
  const warehouse = ctx.columnsForType("Industrial").map((c) => c.key);
  assert.ok(warehouse.includes("tenancy"));
  assert.ok(warehouse.includes("year_built"));
  const land = ctx.columnsForType("Land").map((c) => c.key);
  assert.equal(land.includes("tenancy"), false);
  assert.equal(land.includes("year_built"), false);
});

test("land's comp table leads with acres and $/acre, and a bare-digit size gets its commas (2026-10-21)", () => {
  const start = html.indexOf("  const BASE_COLUMNS = [");
  const fn = html.indexOf("  function columnsForType(type, txFocus) {", start);
  const end = html.indexOf("\n  }", fn);
  const ctx = vm.createContext({});
  new vm.Script(html.slice(start, end + 4) + "\n;this.columnsForType = columnsForType; this.cellShown = cellShown;", { filename: "index.html" }).runInContext(ctx);
  const land = ctx.columnsForType("Land").map((c) => c.key);
  const at = (k) => land.indexOf(k);
  assert.equal(at("price_per_acre"), at("lot_acres") + 1, "$/acre sits beside Acres: " + land.join(","));
  assert.ok(at("price_per_acre") < at("price_or_rate") && at("price_or_rate") < at("size_sqft") && at("size_sqft") < at("price_per_sqft"),
    "the square-foot pair follows the price on a land report: " + land.join(","));
  assert.equal(new Set(land).size, land.length, "no column twice");
  // Every other type keeps its order: Size, then the price, then $/SF.
  const office = ctx.columnsForType("Office").map((c) => c.key);
  assert.ok(office.indexOf("size_sqft") < office.indexOf("price_or_rate"));
  const size = { key: "size_sqft" };
  assert.equal(ctx.cellShown(size, "339768"), "339,768");
  assert.equal(ctx.cellShown(size, "20,000 SF"), "20,000 SF", "a size written with its own unit is left as written");
  assert.equal(ctx.cellShown(size, "950"), "950");
  assert.equal(ctx.cellShown({ key: "price_or_rate" }, "5070000"), "5070000", "only the size is reformatted");
});

test("a land report leads per acre from the lot size when no acreage was typed (2026-10-21)", () => {
  // The whole function, up to the next one: a fixed 40,000-character window
  // stopped reaching the $/SF branch when the net-lease branches went in
  // ahead of it (2026-11-23).
  const hero = html.slice(html.indexOf("  function renderOwnerHero(parsed, meta) {"), html.indexOf("  function sellTodayEstimate(parsed, meta) {"));
  assert.match(hero, /if \(meta\.type === "Land" && sizeR && !\(numericValue\(\(s\.details \|\| \{\}\)\.lot_acres\) > 0\)\) \{\s*acresFromLot = Math\.round\(\(\(sizeR\.min \+ sizeR\.max\) \/ 2 \/ 43560\) \* 100\) \/ 100;/);
  assert.match(hero, /const altRange = altBasisRange\(meta, sAlt, saleComps, parsed\);/);
  assert.match(hero, /const altEntry = altBasisEntry\(meta, sAlt, saleComps, parsed\);/);
  assert.match(hero, /: sizeSource === "public_record" \? " \(the lot size from public records\)"/);
  assert.doesNotMatch(hero, /the lot size you entered/, "a bulk run stores its own lookup as the subject's size: never claim the member typed it");
  const foot = html.slice(html.indexOf("  function renderTableFoot() {"), html.indexOf("  function renderTableFoot() {") + 3000);
  assert.match(foot, /const rateKey = acre \? "price_per_acre" : "price_per_sqft";/);
  assert.match(foot, /\+ \(acre \? "\/acre" : "\/SF"\);/);
  assert.doesNotMatch(hero.slice(hero.indexOf("} else if (altRange) {")), /^[^\n]*`Building size wasn't needed for this estimate\.`\s*\+ smallNNote/m,
    "a land parcel is not told its building size was not needed");
  const chart = html.slice(html.indexOf("  function renderMarketChart() {"), html.indexOf('    // "You" marker on top.'));
  assert.match(chart, /const perAcre = isLandChart\(sales\);/);
  assert.match(chart, /aria-label="Sale comps by price per \$\{perAcre \? "acre" : "square foot"\}"/);
  assert.match(html, /<p id="chartCaption" class="text-xs text-ink-3 mb-3">Sale comps by price per square foot\. Lease comps are excluded\.<\/p>/);
});

test("comps table rows are compact throughout, and notes stay on one line", () => {
  assert.match(html, /#compsTable td,\s*#compsTable thead th button \{ padding: 6px 12px; \}/);
  assert.match(html, /td\.comp-notes/);
  assert.match(html, /col\.key === "notes" \? "comp-notes/);
});

test("a glued street number still counts as a house, so the value hero shows", () => {
  // 1210N17th st (Boise North End) is a real address people type without a
  // space after the number. The hero used /^\s*\d+\s/, which hid
  // Low/Likely/High and treated it as a city-only search.
  const src = html.match(/function houseNumberOf\(address\) \{[\s\S]*?\n  \}/);
  assert.ok(src, "could not find houseNumberOf — was it renamed or moved?");
  const ctx = vm.createContext({});
  new vm.Script(src[0] + "\n;this.fn = houseNumberOf;", { filename: "index.html" }).runInContext(ctx);
  assert.equal(ctx.fn("1210N17th st"), "1210");
  assert.equal(ctx.fn("1210 N 17th St, Boise, ID"), "1210");
  assert.equal(ctx.fn("Boise ID"), null);
  assert.equal(ctx.fn("One Wilshire Blvd"), null);
  const hero = html.match(/function renderOwnerHero\(parsed, meta\) \{[\s\S]{0,1200}/);
  assert.ok(hero, "could not bound renderOwnerHero");
  assert.match(hero[0], /houseNumberOf\(meta\.address\)/);
  assert.equal(/hasStreetNumber = \/\^\\s\*\\d\+\\s\//.test(hero[0]), false,
    "the hero must not still require a space after the house number");
});

// ---------------------------------------------------------------------------
// The shared-report lock card. A stranger holding a forwarded link is the one
// visitor who reaches this app without choosing to, and /r/<id> is the only
// path the account wall lets through — so this card is the whole conversion
// surface for the only feature that reaches people who have never heard of us.
// ---------------------------------------------------------------------------

test("the shared-report card ships hidden and is swapped in by applySharedLock", () => {
  assert.match(html, /id="lockShared" class="hidden"/,
    "the shared variant must be hidden until a shared report is actually on screen");
  assert.match(html, /id="lockDefault"/, "the generic card needs its own wrapper to hide");
  assert.match(html, /function applySharedLock\(meta\)/, "one function owns the swap");
  // applySearchLock stays the only thing that decides whether the CARD shows.
  const swap = html.match(/function applySharedLock\(meta\)[\s\S]{0,1400}/)[0];
  assert.equal(/classList\.toggle\("hidden", !locked\)/.test(swap), false,
    "applySharedLock must not take over visibility from applySearchLock");
});

test("the shared status line matches what the reader can actually see", () => {
  // The bug this replaced: one line told every reader to "enter an address
  // above", while a locked reader had the signup card standing where that
  // field would be.
  const fn = html.match(/function showSharedStatus\(\)[\s\S]{0,700}/);
  assert.ok(fn, "showSharedStatus should exist");
  // Through looksSignedIn(), not currentUser: this line is drawn from
  // applySearchLock, which can run before /api/account/me answers, and a
  // signed-in member opening a shared link was told to create an account for
  // the length of that fetch. Same question, one answer (see auth-boot.test.js).
  assert.match(fn[0], /accountWall && !looksSignedIn()/, "it must branch on the lock state");
  assert.match(fn[0], /Create a free account below/, "the locked wording points at the card");
  assert.match(fn[0], /Enter an address above/, "the unlocked wording points at the form");
  assert.match(html, /applySearchLock[\s\S]{0,400}showSharedStatus\(\)/,
    "it must be driven by applySearchLock, since the report renders before /api/config answers");
});

test("an address typed on a shared report survives signup and is never auto-run", () => {
  const fire = html.match(/if \(fireSharedAddress\)[\s\S]{0,600}/);
  assert.ok(fire, "the post-signup consumption should exist");
  assert.match(fire[0], /getElementById\("address"\)/, "it fills the real search box");
  assert.ok(!/requestSubmit|compForm\.submit|runSearch\(/.test(fire[0]),
    "a signup is not consent to spend: prefill and focus, never submit");
  assert.match(html, /pendingSharedAddress = "";\s*\/\/ \.\.\.and must not prefill/,
    "a cancelled signup must not resurrect the address later, like every other pending flag");
});

// ----------------------------------------------------------------------------
// The messaging hub's two client surfaces on My Desk (slice 1, 2026-08-13),
// in Messages since 2026-10-08.
// Spec: docs/superpowers/specs/2026-08-13-messaging-hub-design.md
// NOT the connection hub at /brokers.
// ----------------------------------------------------------------------------

test("every Tailwind class the hub surfaces use is in the vendored stylesheet", () => {
  // The vendored tailwind.css is generated, and a class missing from it
  // silently does not style — CLAUDE.md's standing trap. Three of these
  // (min-w-[220px], border-[#E7E3D9], inline-block) were missing on the first
  // pass and were swapped for vendored equivalents rather than regenerated.
  const css = fs.readFileSync(path.join(__dirname, "..", "tailwind.css"), "utf8");
  for (const cls of ["min-w-0", "inline-flex", "flex-1", "border-t", "pt-2", "gap-2"]) {
    assert.ok(css.includes("." + cls), `tailwind.css is missing .${cls}`);
  }
  // The colours are token classes since 2026-10-30 (#D8D4C9 is border-edge,
  // #68707E text-ink-3, ...), and #ECEAE3 snapped to border-hair on 2026-11-10.
  for (const cls of [".border-hair", ".border-edge", ".text-ink-2", ".text-red", ".text-ink", ".text-ink-3", ".text-ink-mute"]) {
    assert.ok(css.includes(cls + "{"), `tailwind.css is missing ${cls}`);
  }
});

test("the hub surfaces and the shares' failure line left Home with its Reports tab", () => {
  // 2026-10-08: the firm shelf, Sent to you (with the deal rooms opened from
  // those reports) and Your links moved to Messages' Reports view. Their
  // rules moved with them: who may start a deal room, rooms opening in
  // Messages, user-authored text escaped, and a failed read saying nothing
  // has been lost are pinned in test/messages-page.test.js and
  // test/report-inbox.test.js. Home keeps none of it.
  for (const gone of ["function hubCreationAllowed(", "async function renderDeskHubs(", "function drawShareInbox(",
    "function shareInboxRow(", 'id="deskSharesLoadError"', 'id="deskInbox"']) {
    assert.ok(!html.includes(gone), `index.html still carries ${gone}`);
  }
});

test("auto-save lives inside saveHistory, behind the same three guards", () => {
  const start = html.indexOf("function saveHistory(");
  const end = html.indexOf("function dropLegacyHistoryKeys");
  assert.ok(start >= 0 && end > start, "saveHistory / dropLegacyHistoryKeys moved");
  const fn = html.slice(start, end);
  assert.match(fn, /pendingPortfolioRefresh/);
  assert.match(fn, /else if \(currentUser\)/);
  assert.match(fn, /acctApi\("POST", "\/api\/portfolio"/);

  const guarded = html.match(/if \(!\w+\.sample && !\w+\.fromHistory && !\w+\.shared\)[\s\S]{0,80}saveHistory/g) || [];
  assert.ok(guarded.length >= 2, "every renderResults saveHistory call must keep the sample/fromHistory/shared guard");
});

// ----------------------------------------------------------------------------
// FIVE TESTS RETIRED HERE ON 2026-09-01 ("Three Spaces"), and what happened to
// each rule, because a rule that vanishes with its surface is the one a later
// edit reinvents badly.
//
// The workspace stopped drawing a portfolio and a watchlist that day; both
// moved to /vault. Two of these described the desk-level reading strip, which
// went with them and was NOT recreated there — the vault draws three cells in
// its own .strip and needed no new CSS:
//   * "both writers of the markets cell emit the same anatomy" — there was one
//     writer and one placeholder for that fourth cell, and the cell is gone.
//   * "the fourth ledger cell counts new comps, not watched markets"
//   * "the workspace ledger goes 2x2 on a phone instead of four deep"
// A FIRM-level strip belongs on the workspace eventually. It is not this one
// with the labels changed, which is why the CSS came out rather than being
// left standing.
//
// The other two described who sees dollars, and that answer moved SERVER-side:
//   * "the desk branches on portfolioValues, not a raw isPro"
//   * "portfolioValuesOn falls back so a missing field cannot blank a Pro-off
//     desk" — the fallback is subsumed, not dropped. It guarded a stale
//     /api/config body with no such key; vaultReadPayload states
//     portfolioValues on all three of its exits from the entitlement, in the
//     same process that renders the page, so there is no stale body to fall
//     through, and entitlements.js's dark branch already answers true.
// Both are pinned in test/vault-personal-decks.test.js now — "the free
// portfolio is an address list, with no figure anywhere on it" and the two
// run tests that read the 403 and 200 bodies against a real server.
// ----------------------------------------------------------------------------

test("pricing states the Portfolio split in the compare table", () => {
  assert.match(html, /<tr><td>Portfolio<\/td><td class="c">Saved reports, address list<\/td><td class="c">Saved reports, with estimated values<\/td><\/tr>/);
  assert.doesNotMatch(html, /unlimited saved reports/i);
});

test("signed-in desk is Mock A: split rd-form, explorer outside #compForm", () => {
  // Owner signed off on composition A (2026-08-14). This is the signed-in
  // app, not renderHowItWorksHTML. A future edit that puts #marketSearch
  // back inside #compForm would make Enter on a market submit a report.
  assert.match(html, /<div class="rd-kicker enter enter-1">Commercial Comp Reports<\/div>/);
  assert.match(html, /Find out what a property is worth, with comparables to prove it/);
  assert.ok(!html.includes("3–6 cited"), "stale 3–6 cited comps copy must not return");
  assert.ok(!html.includes("3-6 cited"));
  assert.ok(!html.includes("Up to 12"), "a 12-comp cap is a lie once nearby deals join the table");
  assert.match(html, /Cited comps · about a minute · every source disclosed/);
  assert.match(html, /No address\? Find one/);
  assert.ok(!html.includes("No address? Explore a market"));

  const form = html.match(/<form id="compForm"[^>]*>[\s\S]*?<\/form>/);
  assert.ok(form, "compForm is present");
  assert.ok(!/id="marketSearch"/.test(form[0]), "Market Explorer must not live inside #compForm");
  assert.match(form[0], /id="address"/);
  assert.match(form[0], /id="exploreAddrLink"/);
  assert.match(form[0], /id="sampleBtn"/);
  assert.match(form[0], /Value a building/);
  assert.match(form[0], /rd-chamber-head/);
  // Hidden type select is a form sibling of the address row, not a child of
  // it. Inside the row it stopped .rd-cell:last-child matching and doubled
  // the chamber divider on that one row.
  const addrToSelect = form[0].slice(
    form[0].indexOf('for="address"'),
    form[0].indexOf('<select id="propertyType"')
  );
  assert.match(
    addrToSelect,
    /<\/div>\s*<\/div>\s*(?:<!--[\s\S]*?-->\s*)?$/,
    "propertyType must sit after the address rd-row has closed"
  );

  const desk = html.match(/class="rd-form rd-desk"[\s\S]*?id="guestSearchHint"/);
  assert.ok(desk, "desk wraps the form and explorer");
  assert.match(desk[0], /id="marketSearch"/);
  assert.match(desk[0], /id="marketSearchResults"/);
  assert.match(desk[0], /Or read a market/);
  // The chamber is the narrow 1fr column of a max-w-5xl desk. The old
  // "Try any market, e.g. industrial Boise ID" ran past the input's
  // inner width and clipped the state. The note above already says
  // search any market; the placeholder is only the example, with the
  // comma the rest of the product uses. appearance:none drops the
  // searchfield cancel gutter that ate the last letters on top of that.
  // This exact string is ALSO server.js's MARKET_EXAMPLE_MARKER, which the `/`
  // handler swaps for a rotating example; test/routes.test.js pins the two
  // together. What stands here is the fallback, and it names a SEEDED market
  // on purpose — Tab types the example in, and a market with no standing page
  // would make Tab-then-Enter a billed 30-60s build. "industrial Boise, ID"
  // stood here until 2026-08-24 and was never seeded.
  assert.match(desk[0], /placeholder="e\.g\. industrial Ontario, CA"/);
  assert.doesNotMatch(desk[0], /Try any market, e\.g\./);
  // Tab on an empty box types that example in. It is READ off the
  // placeholder rather than kept as a second copy, so the assertion above is
  // also the assertion about what Tab types. The second check is the guard
  // without which Tab would stop moving focus for anyone mid-query.
  assert.match(
    html,
    /getAttribute\("placeholder"\)[\s\S]{0,200}?replace\(\/\^\\s\*e\\\.g\\\.\\s\*\//,
    "the Explorer's Tab example is read off the placeholder, never a second copy"
  );
  assert.match(
    html,
    /e\.key === "Tab" && !e\.shiftKey[\s\S]{0,240}?!input\.value/,
    "Tab only fills the Explorer box while it is empty and unmodified"
  );
  assert.match(html, /\.rd-desk-market-in \{[^}]*appearance:\s*none/);
  assert.equal((desk[0].match(/class="rd-chamber-head"/g) || []).length, 2,
    "both chambers share a rd-chamber-head so the title hairline is one rule");

  assert.match(html, /\.rd-desk \{/);
  assert.match(html, /\.rd-chamber-head \{/);
  assert.match(html, /\.rd-chamber-head \{[^}]*padding:\s*11px 16px/);
  assert.match(html, /\.rd-chamber-lab \{[^}]*line-height:\s*1\.5/);
  assert.ok(
    !/\.rd-desk \{[^}]*overflow:\s*hidden/.test(html),
    "overflow:hidden on .rd-desk would clip the explorer dropdown"
  );
  assert.ok(
    !/\.rd-desk-market \{[^}]*overflow:\s*hidden/.test(html),
    "overflow:hidden on .rd-desk-market would clip the explorer dropdown"
  );
  // Square heads would poke past the 6px card; the desk cannot clip them.
  assert.match(html, /\.rd-desk-build > \.rd-chamber-head \{[^}]*border-radius:\s*6px 0 0 0/);
  assert.match(html, /\.rd-desk-market > \.rd-chamber-head \{[^}]*border-radius:\s*0 6px 0 0/);

  // Focus/Lookback: one site chevron. The background shorthand wiped the SVG
  // and appearance:auto put the native widget back on top of it (three or four
  // arrows in dark mode, where color-scheme:dark adds Chrome's own).
  assert.match(html, /\.rd-in \{[^}]*background-color:\s*transparent/);
  assert.doesNotMatch(html, /\.rd-in \{[^}]*background:\s*transparent/);
  assert.doesNotMatch(html, /^\s*select\.rd-in \{[^}]*appearance:\s*auto/m);
  assert.match(html, /^\s*select\.rd-in \{[^}]*appearance:\s*none/m);

  const home = html.slice(html.indexOf('id="homeInfo"'), html.indexOf("Site footer"));
  // "How it works" was the first of these two until 2026-09-02, when that page
  // was retired and 301'd to /brokers-firms — which was already the second
  // link, so keeping it would have been two links to one destination. /faq
  // took the empty slot: it is the other page a reader on the desk with a
  // question actually wants.
  assert.ok(!/href="\/how-it-works"/.test(home), "the retired page must not be linked here");
  assert.match(home, /href="\/brokers-firms"/);
  assert.match(home, /href="\/faq"/);
  // gap-x-3 was never in the vendored tailwind.css, so the middle dot sat
  // on the F in "For brokers". gap-x-4 is already generated.
  assert.match(home, /gap-x-4/);
  assert.doesNotMatch(home, /gap-x-3/);
  assert.ok(!/id="marketSearch"/.test(home), "explorer moved out of homeInfo");
});

// ----------------------------------------------------------------------------
// The workspace leads (2026-08-29). The owner's instruction was that the
// search chamber and the market explorer stop being the top of the signed-in
// home; before this, #searchSection sat above #deskView in document order and
// nothing pinned it, so nothing stopped it drifting back.
// ----------------------------------------------------------------------------
test("the workspace leads and the chamber follows, in DOM order", () => {
  const iLock = html.indexOf('id="searchLock"');
  const iDesk = html.indexOf('id="deskView"');
  const iChamber = html.indexOf('id="searchSection"');
  const iStatus = html.indexOf('id="statusBox"');
  assert.ok(iLock > -1 && iDesk > -1 && iChamber > -1 && iStatus > -1, "an id vanished");
  assert.ok(iLock < iDesk, "the wall card stays above the workspace");
  assert.ok(iDesk < iChamber, "the workspace opens the page; the chamber follows it");
  assert.ok(iChamber < iStatus, "the chamber still sits above status, loading and results");
});

// ----------------------------------------------------------------------------
// Recent searches follows the chamber (2026-09-02), and both are OFF the
// workspace (owner's call, 2026-09-04): the workspace is the firm's record,
// and Bulk valuation is the comp-report tool. The list is its own block
// outside #deskView and #searchSection (see the markup comment), so nothing
// hides it for free: every seam that changes the view has to decide about
// it, and this counts them. Exactly ONE reveal, in showHomeView — the view
// that shows the chamber the list is the output of.
// ----------------------------------------------------------------------------
test("Recent searches sits under the chamber, shows on the home view only, and is off the workspace", () => {
  const iDesk = html.indexOf('id="deskView"');
  const iChamber = html.indexOf('id="searchSection"');
  const iDeck = html.indexOf('id="historyDeck"');
  const iWrap = html.indexOf('id="historyWrap"');
  const iStatus = html.indexOf('id="statusBox"');
  assert.ok(iDeck > -1 && iWrap > -1, "an id vanished");
  assert.ok(iDesk < iChamber && iChamber < iDeck && iDeck < iWrap && iWrap < iStatus,
    "workspace, then the chamber, then its recent searches, then status");
  assert.ok(iDeck > html.indexOf("</section>", iDesk), "the history deck is OUTSIDE #deskView, which hides wholesale");
  assert.match(html, /id="historyDeck" class="hidden /, "ships hidden; showHomeView reveals it");
  const hide = 'getElementById("historyDeck").classList.add("hidden")';
  const reveal = 'getElementById("historyDeck").classList.remove("hidden")';
  assert.equal(html.split(hide).length - 1, 3, "three hides: showDeskView, beginAssembly and renderResults");
  assert.equal(html.split(reveal).length - 1, 2, "two reveals: showHomeView, and the boot block's home-stack branch");
  const desk = html.slice(html.indexOf("function showDeskView"), html.indexOf("function showHomeView"));
  assert.ok(desk.includes(hide), "the workspace hides the recent searches");
  assert.ok(!desk.includes(reveal), "and never reveals them");
  const homeFn = html.slice(html.indexOf("function showHomeView"), html.indexOf("function showHomeView") + 1400);
  assert.ok(homeFn.includes(reveal), "the home view reveals them under the chamber");
  assert.ok(homeFn.includes("renderHistory();"), "and renders the rows so they are current when the view opens");
  // The load-time twin: /run-report (and a member kept home by a pending
  // address) is the finder standing alone, so the list shows there too — but
  // never under a shared report, which the branch excludes by name.
  const bootAt = html.indexOf("const _sharedPath = ");
  const boot = html.slice(bootAt, bootAt + 2800);
  assert.match(boot, /\} else if \(!_sharedPath\) \{[\s\S]{0,900}?getElementById\("historyDeck"\)\.classList\.remove\("hidden"\);\s*renderHistory\(\);/,
    "the boot block reveals the list on the home stack, never for /r/<id>");
  // A rendering report yields the workspace at BOTH seams; the list would
  // otherwise sit under the comps while they stream in.
  for (const fn of ["function beginAssembly", "renderMap(parsed, meta)"]) {
    const at = html.indexOf(fn);
    assert.ok(at > -1, fn + " not found");
    const windowTxt = fn === "function beginAssembly" ? html.slice(at, at + 6000) : html.slice(at - 2000, at);
    assert.ok(windowTxt.includes(hide), fn + " must hide the recent searches");
  }
});

// ----------------------------------------------------------------------------
// The chamber is OFF the workspace (owner's call, 2026-09-04). From
// 2026-08-28 it showed under the firm decks wearing a "Run a report" deck
// header (#searchDeckHead), and a test here held that showDeskView revealed
// it. Reversed: the workspace is the firm's record and Bulk valuation is the
// comp-report tool. The form still exists — it is the REAL #compForm, read by
// every report restore — and shows on the home view, which rerunHistory
// enters through leaveDesk(). (A report opened or refreshed from Home keeps it
// hidden since 2026-11-10: test/report-from-home.test.js.) The desk header is gone WITH the chamber, not
// left hidden: a heading for a section that is never on this view is a
// stray rule waiting to leak.
// ----------------------------------------------------------------------------
test("the workspace hides the search chamber and the desk header is gone with it", () => {
  const hide = 'getElementById("searchSection").classList.add("hidden")';
  const reveal = 'getElementById("searchSection").classList.remove("hidden")';
  const desk = html.slice(html.indexOf("function showDeskView"), html.indexOf("function showHomeView"));
  assert.ok(desk.includes(hide), "showDeskView hides the chamber");
  assert.ok(!desk.includes(reveal), "and does not reveal it");
  // showHomeView still shows it — the home stack is hero, chamber, homeInfo.
  const homeFn = html.slice(html.indexOf("function showHomeView"), html.indexOf("function showHomeView") + 1400);
  assert.ok(homeFn.includes('["hero", "searchSection", "homeInfo"]'), "the home view shows the chamber standalone");
  assert.ok(!html.includes("searchDeckHead"), "the chamber's workspace deck header is gone, not hidden");
  // The chamber's own head count is untouched: two rd-chamber-head, the
  // building chamber and the market chamber (the Mock-A test measures them).
  const span = html.slice(html.indexOf('id="searchSection"'), html.indexOf('id="historyDeck"'));
  assert.equal(span.split("rd-chamber-head").length - 1, 2);
});

test("a pending landing address keeps a member on the home view, where the form is", () => {
  // A market page's "value a property here" form sends a member to "/?type="
  // with the address in pendingLandingAddress.v1. With the chamber off the
  // workspace, opening the workspace would consume that address into a
  // hidden form. The boot rule reads the key (and only reads it — the
  // consumer below the auth bootstrap still clears it) and stays on home.
  // Anchored on the boot block's own first statement, not on the comment's
  // title — landAfterAuth's comment quotes that title and sits earlier.
  const at = html.indexOf("const _sharedPath = ");
  assert.ok(at > -1);
  const block = html.slice(at, at + 2400);
  assert.match(block, /sessionStorage\.getItem\("pendingLandingAddress\.v1"\)/, "the boot rule reads the pending address");
  assert.doesNotMatch(block, /removeItem\("pendingLandingAddress\.v1"\)/, "and never clears it — the consumer does");
  assert.match(block, /!_sharedPath && !_pendingLanding && location\.pathname === "\/" && looksSignedIn\(\)/,
    "a pending address is an exception to the member-at-/ rule, beside the shared-report one");
  assert.match(block, /location\.pathname === "\/desk"\n/, "/desk itself is unconditional — asking for the desk is asking for the desk");
});

test("a link straight into one report never paints Home's map first", () => {
  // 2026-11-27: a /bulk run's row links to /?recent=<id>; the boot rule sent
  // a member at "/" to the desk, so Home's map drew and was then swapped for
  // the report when its read landed. The report door is decided BEFORE the
  // desk branch, and a failed open puts Home back.
  const at = html.indexOf("const _reportDoor = ");
  assert.ok(at > -1, "the boot rule names the report door");
  const block = html.slice(at, at + 900);
  assert.match(block, /_bootQs\.has\("recent"\)/);
  assert.match(block, /_bootQs\.has\("property"\) && _bootQs\.get\("refresh"\) !== "1"/,
    "?property=&refresh=1 keeps Home up under its confirm dialog");
  const deciderAt = block.indexOf("    if (!_reportDoor) {\n      showDeskView();\n    } else {");
  assert.ok(deciderAt > -1, "the door is decided inside the boot branch: the desk shows only when it is not one");
  const doorAt = block.indexOf("} else {", deciderAt);
  const doorBranch = block.slice(doorAt, block.indexOf("\n    }\n", doorAt));
  assert.ok(doorBranch.includes("setReportOnly(true)"));
  assert.ok(!doorBranch.includes("showDeskView()"), "the door branch never shows the desk");
  const openHist = html.slice(html.indexOf("async function openHistoryReport"), html.indexOf("async function openHistoryReport") + 900);
  assert.ok(openHist.indexOf("reportDoorFailed()") < openHist.indexOf("showStatus("), "a missing report falls back to Home, then says why");
  const openProp = html.slice(html.indexOf("async function openPortfolioItem"), html.indexOf("async function openPortfolioItem") + 2000);
  assert.match(openProp, /catch \(ex\) \{ reportDoorFailed\(\);/);
});

test("the workspace header carries no Run a report door", () => {
  // Owner's call, 2026-09-24: the red #deskRunReport link to /bulk repeated
  // the rail's Comp report row and the CTA, so the header is the heading
  // alone. The comp-report tool stays reachable from the rail.
  assert.ok(!html.includes('id="deskRunReport"'), "the workspace header offers no report door");
  const at = html.indexOf('<section id="deskView"');
  const head = html.slice(at, html.indexOf("</h2>", at) + 900);
  assert.doesNotMatch(head.replace(/<!--[\s\S]*?-->/g, ""), /Run a report/, "no Run a report control in the workspace header");
  assert.ok(!/<a href="\/run-report"/.test(html), "no nav row points at /run-report any more");
});

test("a fresh sign-in lands on the workspace, and only where that is the answer", () => {
  // The owner's report (2026-09-04): "when I first log into CompNinja I land
  // on this page, but I really want to land on the workspace."
  //
  // The route was never wrong. A fresh LOAD of "/" has opened the workspace
  // for a member since 2026-08-28, but signing in happens in a modal over an
  // already-painted page and nothing re-asked the question — so the one
  // visitor who had just PROVED they are a member was the one left on the
  // marketing stack.
  assert.match(html, /function landAfterAuth\(\) \{/,
    "there is no single owner of where a sign-in lands");
  const fn = html.slice(html.indexOf("function landAfterAuth() {"));
  const body = fn.slice(0, fn.indexOf("\n  }") + 4);

  // 1. The SAME condition as the boot rule and the popstate listener. Three
  //    descriptions of one fact — where a member belongs — and the failure
  //    mode is that they drift apart rather than that any one of them breaks.
  //    /run-report is excluded BY that condition and deliberately so: it is
  //    somewhere a member went on purpose to run a report, and moving them off
  //    it would undo the page added on the same day.
  assert.ok(body.includes('location.pathname !== "/" && location.pathname !== "/desk"'),
    "landAfterAuth does not ask the boot rule's question, so /r/<id> or /run-report can be hijacked");
  assert.ok(body.includes("enterDesk()"),
    "it goes somewhere other than through the one function that owns the view swap");

  // 2. Never over the top of a report. Somebody who signed in to save or share
  //    what is on screen must not have it swapped for an empty workspace —
  //    from where they sit that is a lost report.
  assert.ok(body.includes('getElementById("results").classList.contains("hidden")'),
    "a sign-in over a rendered report would replace it with the workspace");

  // 3. It runs LAST in the auth handler and only when nothing else claimed the
  //    sign-in. Every one of those flags is somebody who said where they were
  //    going before they were asked for an account.
  const submit = html.slice(html.indexOf('getElementById("acctForm").addEventListener'));
  const call = submit.indexOf("landAfterAuth();");
  assert.ok(call > -1, "the auth handler never calls it");
  const guard = submit.slice(0, call);
  for (const flag of ["firePendingSave", "firePendingPlan", "firePendingExplore", "fireSharedAddress"]) {
    assert.ok(guard.lastIndexOf("!" + flag) > guard.lastIndexOf("const " + flag),
      flag + " does not gate the landing, so a pending action is thrown away for a workspace");
  }
  assert.ok(guard.includes('getElementById("acctImport").classList.contains("hidden")'),
    "the import prompt leaves the modal open on a question; landing behind it hides the question");

  // 4. ...which is why the prompt's two exits call it themselves.
  for (const id of ["acctImportYes", "acctImportNo"]) {
    const at = html.indexOf(id + '").addEventListener');
    assert.ok(at > -1, id + " has no handler");
    assert.ok(html.slice(at, at + 1400).includes("landAfterAuth()"),
      id + " answers the import question and then strands the new member on the landing page");
  }
});

test("?refresh=1 replays the search; ?property alone reopens the saved report", () => {
  // /vault lists a member's portfolio since 2026-09-01 and its rows are links,
  // because that page can neither render a report nor replay a search -- both
  // need the real #compForm and every rule hanging off it, all of which live
  // here. So Refresh there is this door with one more parameter on it, rather
  // than a second search path nobody would keep in step.
  const at = html.indexOf('const propParam = new URLSearchParams(location.search).get("property")');
  assert.ok(at > -1, "the ?property handler moved");
  const blk = html.slice(at, at + 700);
  assert.match(blk, /const wantsRefresh = qs\.get\("refresh"\) === "1"/, "the flag is read");
  assert.match(blk, /qs\.delete\("refresh"\)/,
    "and cleared with ?property, or a reload would re-run a billed search");
  assert.match(blk, /if \(wantsRefresh\) refreshPortfolioItemById\(propParam\)/, "refresh replays");
  assert.match(blk, /else openPortfolioItem\(propParam\)/, "without it, the saved report opens");
});

test("Refresh survives a row whose report never landed", () => {
  // refreshPortfolioItemById was extracted on 2026-09-01 when the desk's button
  // and /vault's new link both needed it. The button went with the portfolio
  // table later the same day, so the URL is the only door now -- which is
  // exactly why the guard below matters more than it did as a button.
  assert.match(html, /async function refreshPortfolioItemById\(id\)/, "the door exists");
  // refreshPortfolioItem replays item.payload.meta. A row whose payload never
  // landed would throw on that read -- survivable as a button on a row this
  // page had just drawn, not survivable from a URL anyone can type, where the
  // symptom is a page that visibly does nothing.
  const at = html.indexOf("async function refreshPortfolioItemById(id)");
  const fn = html.slice(at, at + 900);
  assert.match(fn, /if \(full\.payload && full\.payload\.meta\) refreshPortfolioItem\(full\)/,
    "the missing-payload case must be checked, not assumed");
  assert.match(fn, /no saved report to re-run/, "and answered in words a person can act on");
  assert.match(fn, /Nothing has been lost/,
    "a failed read says nothing is gone — the desk's standing rule for saved work");
});

// The dangling-getElementById check lives in test/routes.test.js, not here.
// It was written in this file first and immediately caught a FALSE positive:
// #testerBadge is injected at serve time from server.js's TESTER_BADGE marker,
// exactly as the nav links and the bulk run view are, so it is never in the
// static bytes. The invariant is about the page a browser runs, which means it
// has to be asserted against the SERVED page.
test("no Data row in the rail or the account menu; a property you own is added on Home", () => {
  // Draft C (2026-10-07): deals and holdings are a tab of Home. The vault
  // they opened into was taken apart on 2026-10-13 (/comps and /pipeline),
  // and must not drift back into the account menu either, which is where it
  // was buried before 2026-08-29.
  const railNav = html.slice(html.indexOf('id="myDeskLink"'), html.indexOf('id="acctMenuWrap"'));
  assert.ok(!railNav.includes('id="menuVaultLink"'), "the Data row is back in the rail");
  const acctMenu = html.slice(html.indexOf('id="acctMenu"'), html.indexOf('id="signOutBtn"'));
  assert.ok(!acctMenu.includes('href="/vault"'), "the vault is back inside the account menu");
  const home = html.slice(html.indexOf('id="homeMap"'), html.indexOf('id="hmMap"'));
  // "Add a property" asks which kind (2026-10-07). Since 2026-10-09 a deal
  // is a development firm's alone, added here on Home (home-sites.js's form
  // in #hmMineAdd), so the deal choice starts hidden and shows for that
  // member only. A property you own is added here by everyone since
  // 2026-10-13 (it opened the vault's Properties form until then), and
  // without home-sites.js there is no other page to send it to, so neither
  // choice shows (HOMEMAP.addWhere decides both).
  assert.ok(home.includes('<a id="hmAddDeal" class="hm-ch hidden" href="#properties">'), "the deal choice must start hidden");
  assert.ok(home.includes('<a id="hmAddOwn" class="hm-ch" href="#properties">'), "no own-it choice opening Home's form");
  assert.ok(!html.includes("?add=own"), "a link to the vault's Properties form, which is gone");
  assert.ok(html.includes('document.getElementById("hmAddOwn").classList.toggle("hidden", !(ownAt === "home" && here));'));
  assert.ok(home.includes('<div id="hmMineAdd"></div>'), "no place for Home's own add form");
  assert.ok(!home.includes('id="hmAddMine"'), "the single Only-you choice is back");
  assert.ok(!home.includes("?add=buy"), "a deal added on The Board's wall, which is gone");
  assert.ok(html.includes('const dealAt = HOMEMAP.addWhere("buy", hmFirmKind()), ownAt = HOMEMAP.addWhere("own", hmFirmKind());'));
  assert.ok(html.includes('document.getElementById("hmAddDeal").classList.toggle("hidden", !(dealAt === "home" && here));'));
  // The empty account's start card asks the same question in the same place.
  assert.ok(home.includes('<a id="hmStartProp" class="hm-st" href="#properties">'));
  const start = html.slice(html.indexOf('getElementById("hmStartProp").addEventListener('), html.indexOf("// ---- The map"));
  assert.ok(start.includes('setHomeTab("properties");') && start.includes("hmSetAddChoice(true);"), "the start card no longer opens the chooser");
  // Both kinds of card hide by class, so each needs its .hidden companion
  // (without one, "Start a firm" showed to a member already in a firm).
  assert.ok(html.includes(".hm-ch.hidden { display: none; }"));
  assert.ok(html.includes(".hm-st.hidden { display: none; }"));
});

test("Home's Today reads new BOV requests without writing, and only once the page is shown", () => {
  // The Pipeline left the rail with the Data row (Draft C), so a broker's new
  // requests come to Today instead. GET /api/broker/leads seeds the member's
  // coverage on a first open, which is a WRITE: Home asks with ?noseed=1 so
  // only the Pipeline's own first open ever does that, and it waits for a
  // prerendered Home to be shown (CLAUDE.md's rule 15) like the permits read.
  const at = html.indexOf("function hmLoadLeads(");
  assert.ok(at > 0, "hmLoadLeads is gone");
  const body = html.slice(at, html.indexOf("\n  }\n", at));
  assert.ok(body.includes('fetch("/api/broker/leads?noseed=1"'), "Home must never seed coverage");
  assert.ok(body.includes("hmWhenShown("), "the read must wait for a prerendered page to be shown");
  const shown = html.slice(html.indexOf("function hmWhenShown("), html.indexOf("function hmLoadLeads("));
  assert.match(shown, /document\.prerendering[\s\S]*prerenderingchange/);
  // A development firm has no Pipeline (vault-page.js's applyShop), so it is
  // never asked.
  assert.ok(html.includes('const hmCanLeads = () => hmCanVault() && !(myFirm() && myFirm().kind === "development");'));
});

test("a member's own properties are worked in place on Home's Properties tab, deals for a development firm only", () => {
  // The owner's call (2026-10-09): "Development firms only and integrate it
  // into the property section of the home page." /vault's Sites tab and The
  // Board's deal wall are gone, so no Home link may point at either. Since
  // 2026-10-13 what every member owns opens here too (the vault and its
  // Properties tab were taken apart), so no link points at that either.
  assert.ok(!html.includes("/vault#sites") && !html.includes("?add=buy"), "a link to the old Sites tab or the wall's form");
  assert.ok(!html.includes("/vault#properties"), "a link to the vault's Properties tab, which is gone");
  assert.ok(!/dealsHref|addHref/.test(html), "the old link helpers are back");
  // Both scripts load, guarded: without them the rows list and open nothing.
  assert.match(html, /<script src="\/home-map\.js"><\/script>[\s\S]*<script src="\/sites\.js"><\/script>\s*<script src="\/home-sites\.js"><\/script>/);
  assert.ok(html.includes('const hmWorkHere = () => typeof HOMESITES !== "undefined" && typeof SITES !== "undefined";'),
    "the working pane is for every member's own rows");
  // HOMESITES is told whether this member has deals, and whether a Tracking
  // status (Pro) may be written, so it never offers what the server refuses.
  assert.ok(html.includes("deals: () => HOMEMAP.dealsOn(hmFirmKind()),"));
  assert.ok(html.includes("canSites: hmCanVault(), today: hmTodayIso(), share: deskSitesShare }),"));
  // The Owned group's head adds the buildings up (HOMEMAP.ownedTotal).
  assert.ok(html.includes("const own = HOMEMAP.ownedTotal(hmRows);"));
  assert.ok(html.includes('[["buying", "Buying", buyNote], ["owned", "Owned", ownNote],'));
  // Deals are listed and dated only for that member (HOMEMAP decides).
  assert.match(html, /HOMEMAP\.properties\(\{[^}]*firmKind: hmFirmKind\(\),\s*shareOrg: deskSitesShare \? deskSitesShare\.orgId : "" \}\)/);
  assert.match(html, /HOMEMAP\.agenda\(\{[\s\S]{0,400}firmKind: hmFirmKind\(\), today, shareOrg: deskSitesShare \? deskSitesShare\.orgId : "" \}\)/);
  // A row of the member's own opens its pane; every row still opens its map card.
  const row = html.slice(html.indexOf("function hmPropRow("), html.indexOf("function hmGroupHead("));
  assert.ok(row.includes("row._hm = r;") && row.includes("const works = hmWorkHere() && (r.siteId != null || r.portfolioId != null);"));
  assert.ok(row.includes("const open = () => { hmSelect(r.key, {}); if (works) hmOpenWork(r.key, { toggle: true }); };"));
  // A redraw (a geocode landing, say) puts the open pane back with whatever
  // is half typed in it: the focus is noted before the list is cleared.
  const draw = html.slice(html.indexOf("function drawHomeMap("), html.indexOf("function setHomeTab("));
  assert.ok(draw.indexOf("const hmFocus = document.activeElement;") < draw.indexOf('props.textContent = "";'));
  assert.ok(draw.includes("hmPlaceWork(hmFocus);"));
  // After a write the deals and holdings are read fresh, and a failed read
  // keeps what was on screen: an outage is never an absence.
  const reload = html.slice(html.indexOf("async function hmReloadMine("), html.indexOf("function hmOpenWork("));
  assert.ok(reload.includes("if (deskSites == null) deskSites = before;"));
  assert.ok(reload.includes('acctApi("GET", "/api/portfolio")') && reload.includes("portfolioKeys.clear();"));
  // The pane's styles use the theme's tokens only, so dark mode holds. They
  // are home-sites.css since 2026-10-12, shared with /sites, and Home links it.
  assert.ok(html.includes('<link rel="stylesheet" href="/home-sites.css" />'), "Home no longer loads the pane's styles");
  assert.ok(!/^\s*\.hs-pane \{/m.test(html), "the pane's styles are restated in index.html");
  const css = fs.readFileSync(path.join(__dirname, "..", "home-sites.css"), "utf8");
  assert.ok(css.length > 2000, "the pane's styles moved");
  assert.doesNotMatch(css.replace(/rgba\(15, 23, 42, \.\d+\)/g, ""), /#[0-9a-f]{3,6}\b|rgba?\(/i, "a literal colour in the pane's styles");
});


// The workspace header's profile cluster is pinned by "the workspace header
// does not say who you are at all" further down -- it started life as that
// pass's own test and absorbed this one, rather than two tests asserting the
// same removals under different names.

// ----------------------------------------------------------------------------
// The attention line (2026-08-29). The workspace opened with numbers and lists
// and nothing that was waiting on the member. It names ONE thing, because one
// thing is what the data honestly supports: new comps are already the ledger's
// fourth cell a line above, a pending firm invitation is already the first
// deck a line below, and lease expiries never reach this surface at all.
// ----------------------------------------------------------------------------
test("the workspace header carries no second account circle or photo cluster", () => {
  // (Renamed 2026-09-25. Draft C's banner greets the member by first name —
  // the owner's pick — which is a different thing from the circle and the
  // "Signed in as" line below: the rail still holds the one account circle.)
  // The row carried the circle, "Signed in as {name}" and "Add a photo",
  // beside a nav that already shows the same photo and account menu. It came
  // down in two passes on 2026-08-29. The first took the greeting and the
  // labelled button and KEPT the circle, because the circle is itself the
  // upload trigger and because the settings panel had no Remove -- so dropping
  // the cluster would have deleted the only way to take a photo off an
  // account. Both were true, and the second pass removed that blocker instead
  // of arguing with it: #settingsAvatarRemove carries Remove now, so the whole
  // cluster could go. Under NAV_SHELL=rail that is the point -- the account
  // circle is pinned bottom-left in the sidebar, so a second one top-right is
  // the same face twice on one screen.
  const at = html.indexOf('id="deskView"');
  const head = html.slice(at, html.indexOf('id="checkoutNotice"'));
  const gone = ["deskAvatarBtn", "deskAvatarPhoto", "deskAvatarInitial",
                "deskHello", "deskAvatarChange", "deskAvatarRemove", "deskAvatarMsg"];
  for (const id of gone) {
    assert.ok(!head.includes('id="' + id + '"'), id + " is gone from the workspace header");
    // Nothing may still REACH one either: several were unguarded reads, and an
    // unguarded getElementById on a deleted node throws and takes the desk
    // down with it. This is the half a comment cannot enforce.
    assert.ok(!html.includes('getElementById("' + id + '")'), "no live reference to " + id);
  }
  // The capability has to survive the move in BOTH directions. A panel that can
  // add a photo and never take one off is the loss the first pass refused to
  // take, and it would be just as real now.
  assert.ok(html.includes('id="settingsAvatarBtn"'), "settings adds and changes");
  assert.ok(html.includes('id="settingsAvatarRemove"'), "settings removes");
  assert.ok(html.includes(`getElementById("settingsAvatarRemove").addEventListener`),
    "and Remove is wired, not merely drawn");
  // The picker stays where it is: #settingsAvatarBtn clicks it, so the photo
  // pipeline still has exactly one entry.
  assert.ok(html.includes('id="deskAvatarFile"'), "the one hidden input stays");
});

// ----------------------------------------------------------------------------
// Workspace polish, 2026-08-29. Report branding was a permanently-expanded
// form on the daily workspace: measured at 629px against 568px for the whole
// portfolio deck, i.e. a set-once setting taking more of the page than
// everything the member owns. Collapsing it took the page from 2371px to
// 1859px. None of this surface was pinned before.
// ----------------------------------------------------------------------------
// ----------------------------------------------------------------------------
// One profile, reused everywhere (2026-09-02). The branding form fills its
// EMPTY fields from what the account already holds (GET /api/branding's
// `suggested`), says so, and never lets a seeded-but-unsaved form read as a
// letterhead that exists. The submission modal and the create-a-firm box read
// the same facts back.
// ----------------------------------------------------------------------------
test("the branding form fills empty fields from what the account knows, and says so", () => {
  assert.ok(html.includes("function fillBrandForm(brand, suggested)"), "the fill takes the suggestion as its second argument");
  assert.match(html, /id="brandSeedNote" class="hidden /, "the seed note ships hidden and only fillBrandForm reveals it");
  assert.equal((html.match(/fillBrandForm\(currentBranding, currentSuggested\)/g) || []).length, 2,
    "the load and the scope fallback both pour the suggestion into the member's own scope");
  assert.ok(html.includes("fillBrandForm(null)"), "a delete still blanks the form rather than re-seeding it");
  const sum = html.slice(html.indexOf("function renderBrandSummary"), html.indexOf("function renderBrandPreview"));
  assert.match(sum, /suggested, not saved yet/, "the summary must not claim a letterhead exists for a seeded form");
  // The prefill lives on the modal itself since 2026-09-04 (the Broker
  // deck's button that carried it left the workspace).
  const at = html.indexOf("function openCompModal()");
  const sub = html.slice(at, at + 1600);
  assert.match(sub, /compBrokerCompany/);
  assert.match(sub, /compBrokerPhone/);
  assert.match(sub, /currentBranding \|\| currentSuggested/, "saved branding first, then the suggestion");
  assert.ok(html.includes("function seedFirmNameInput()"), "the create-a-firm box is seeded through one function");
  assert.equal((html.match(/seedFirmNameInput\(\);/g) || []).length, 2, "called from the create state and from the branding read, whichever lands second");
});

test("a logo can be read off the firm's website, through the same resizer a chosen file takes", () => {
  assert.match(html, /id="brandLogoSite"[^>]*inputmode="url"/, "the address field");
  assert.ok(html.includes('id="brandLogoImport"'), "the import control");
  const at = html.indexOf('getElementById("brandLogoImport").addEventListener');
  assert.ok(at > -1, "the import handler is gone");
  const handler = html.slice(at, at + 1600);
  assert.match(handler, /fetch\("\/api\/branding\/logo-from-site"/);
  assert.match(handler, /pendingLogo = await resizeLogoDataUri\(body\.logo\)/, "the imported picture obeys the chosen-file size rules");
  assert.match(handler, /Press Save to keep it/, "it is kept only on Save");
  // ONE resizer: the file door reads the file and hands the data URI to it.
  assert.equal((html.match(/function resizeLogoDataUri\(/g) || []).length, 1);
  assert.match(html, /fr\.onload = \(\) => resolve\(resizeLogoDataUri\(String\(fr\.result \|\| ""\)\)\);/);
});

test("report branding is collapsed behind a summary that states what is saved", () => {
  const at = html.indexOf('id="deskBranding"');
  assert.ok(at > -1, "the branding section is still there");
  // Inside the Firm & branding panel since 2026-09-03: after the firm
  // section, before the panel's Close row, and nowhere else.
  assert.equal(html.split('id="deskBranding"').length - 1, 1, "exactly one branding section");
  const panelAt = html.indexOf('id="firmModal"');
  const closeAt = html.indexOf('id="firmClose"');
  assert.ok(panelAt > -1 && closeAt > -1);
  assert.ok(panelAt < html.indexOf('id="deskFirm"') && html.indexOf('id="deskFirm"') < at && at < closeAt,
    "the branding section sits in the panel, after the firm section and before Close");
  const sec = html.slice(at, closeAt);
  assert.ok(sec.includes('<details id="brandBox"'), "the form collapses");
  assert.ok(sec.includes('id="brandSummary"'), "the collapsed row carries a state line");
  // The rule and the explanation stay OUTSIDE the details, so the deck still
  // reads as furnished rather than as a lone twisty.
  assert.ok(sec.indexOf("Report branding") < sec.indexOf("<details"),
    "the section rule stays above the collapse");
  // Every control the save/delete/preview handlers reach by id must still be
  // inside it — collapsing must not have dropped one.
  for (const id of ["brandLogoPreview", "brandLogo", "brandLogoRemove", "brandLogoFile",
                    "brandFirm", "brandPreparer", "brandPhone", "brandEmail", "brandLicense",
                    "brandDisclaimer", "brandMsg", "brandSave", "brandDelete", "brandPreview"]) {
    assert.ok(sec.includes('id="' + id + '"'), id + " must survive the collapse");
  }
  // The summary is written from the live form by renderBrandPreview, which
  // already runs on load, save, delete, logo change and every keystroke — so
  // the line cannot drift from the form the way a separate updater would.
  const prev = html.slice(html.indexOf("function renderBrandPreview"), html.indexOf("function renderBrandPreview") + 400);
  assert.ok(prev.includes("renderBrandSummary("), "the summary rides the function that already tracks state");
  // #brandMsg lives inside the collapsed box, so a FAILED LOAD would report
  // into something nobody can see. Both load-failure paths open it.
  const loadAt = html.indexOf("function loadBranding");
  const load = html.slice(loadAt, html.indexOf("brandingLoadPromise = null", loadAt));
  assert.equal((load.match(/openBrandBox\(\)/g) || []).length, 2,
    "both load-failure paths must open the box so the message is visible");
});

test("the branding summary row keeps its box when open and says Close, not Edit ✕", () => {
  // 2026-09-04, owner's complaint on the live panel: the open row dropped its
  // bottom edge to merge with a card that is not directly beneath it, and
  // carried a stray glyph. The row is a whole box in both states and the
  // affordance is a word the toggle handler writes.
  assert.ok(!html.includes("details[open] > .dk-sum"), "no open-state override on the summary box");
  assert.ok(!/\.dk-sum-a::after/.test(html), "no glyph appended to the affordance");
  assert.ok(html.includes('<span id="brandSumAct" class="dk-sum-a">Edit</span>'));
  const at = html.indexOf('getElementById("brandBox").addEventListener("toggle"');
  assert.ok(at > -1, "the box's toggle event writes the affordance");
  const h = html.slice(at, at + 300);
  assert.ok(h.includes('"Close" : "Edit"'), "Close while open, Edit while closed");
});

test("the workspace has no Account deck; the plan lives in Settings, with the admin's way out", () => {
  // 2026-09-03, owner's call: the workspace is work only. Report branding
  // moved into the Firm & branding panel and the plan card went, because it
  // duplicated the Settings panel's plan row — except for ONE control, the
  // admin's "View as a free user", which CLAUDE.md says must keep working.
  for (const gone of ['id="deckAccount"', 'id="billingCard"', 'id="billingStatus"', 'id="billingUpgradeBtn"',
                      'id="billingPortalBtn"', 'id="billingError"']) {
    assert.ok(!html.includes(gone), gone + " came back");
  }
  const rowAt = html.indexOf('id="settingsPlanRow"');
  const row = html.slice(rowAt, html.indexOf('id="settingsPlanError"', rowAt));
  assert.ok(row.includes('id="billingAdminOffBtn"'), "the admin's way out of comped Pro sits in the Settings plan row");
  assert.ok(row.includes("View as a free user"));
  const fnAt = html.indexOf("function refreshBillingUI");
  const fn = html.slice(fnAt, html.indexOf("\n  }\n", fnAt));
  assert.ok(fn.includes('getElementById("billingAdminOffBtn").classList.toggle("hidden", !isAdminPro())'),
    "refreshBillingUI still reveals it for an admin only");
  assert.ok(html.includes('getElementById("billingAdminOffBtn").addEventListener("click", dropAdminAccess)'));
  // A failed portal open lands on a line somebody can see.
  const portalAt = html.indexOf("async function openBillingPortal");
  assert.ok(html.slice(portalAt, portalAt + 600).includes('errEl || document.getElementById("settingsPlanError")'));
});

test("Escape closes the Firm & branding panel and never falls through it", () => {
  // Branding inputs live in the panel now, so Escape from one must close the
  // panel — not blur, then close the report or leave the desk underneath.
  const at = html.indexOf("const MODAL_CANCELS = [");
  const list = html.slice(at, html.indexOf("];", at));
  assert.ok(list.includes('["firmModal", "firmClose"]'), "the panel is in the Escape list");
  const guards = html.match(/\["leadModal", "acctModal", "compModal", "confirmModal", "pricingModal", "shareModal", "settingsModal", "testerModal"(, "firmModal")?\]/g) || [];
  assert.equal(guards.length, 2, "both Escape guards are still there");
  for (const g of guards) assert.ok(g.includes('"firmModal"'), "an Escape guard does not name the panel: " + g);
});

test("Home opens on its map, not a subtitle", () => {
  // The subtitle went on 2026-09-04 with the Ledger redesign: after four
  // rewrites it was a sentence about where things are NOT, above an empty
  // form. The firm strip was the opening statement after it; since
  // 2026-10-07 it is Home's one map, the first thing inside #myDesk (so the
  // one-paint hold covers it), and the strip, the banner and the decks are
  // gone rather than hidden.
  const desk = html.indexOf('<section id="myDesk"');
  const map = html.indexOf('id="homeMap"');
  assert.ok(desk > 0 && map > desk, "#homeMap is inside #myDesk");
  const before = html.slice(html.indexOf(">", desk) + 1, map).replace(/<!--[\s\S]*?-->/g, "");
  assert.match(before, /^\s*<div $/, "#homeMap is the first element in #myDesk");
  for (const id of ["deskStrip", "deskHero", "deckFirm", "deskAgenda", "deskBuildings"]) {
    assert.ok(!html.includes(`id="${id}"`), `#${id} left with the old Home and must not come back`);
  }
  assert.ok(!html.includes("data-deck"), "Home has no decks");
  for (const gone of [
    "Your firm's buildings, conversations and shelf, and everything you have shared.",
    "Your firm's shelf, and everything you have shared.",
    "Your recent searches and tracked properties.",
  ]) assert.ok(!html.includes(gone), `a workspace subtitle must not come back: "${gone}"`);
  assert.ok(!/mt-3">Your properties,/.test(html),
    "the subtitle must not promise a portfolio this page no longer draws");
});

// ----------------------------------------------------------------------------
// Tab fills the rotating "e.g." address. The placeholder is a real building
// someone can try, but it used to be display-only: Tab jumped to the next
// field and left the box empty. The strip and the "should Tab accept?"
// decision are pure so they can be tested without a DOM; the listener is
// pinned as wiring so a later edit cannot keep the helper and drop the Tab.
// ----------------------------------------------------------------------------

function loadTabFillExample() {
  const fromPh = html.match(/function exampleValueFromPlaceholder\(placeholder\) \{[\s\S]*?\n  \}/);
  const tabFill = html.match(/function tabFillExample\(e, currentValue, placeholder\) \{[\s\S]*?\n  \}/);
  assert.ok(fromPh, "could not find exampleValueFromPlaceholder in index.html");
  assert.ok(tabFill, "could not find tabFillExample in index.html");
  const ctx = vm.createContext({});
  new vm.Script(fromPh[0] + "\n" + tabFill[0] +
    "\n;this.fromPh = exampleValueFromPlaceholder; this.tabFill = tabFillExample;",
    { filename: "index.html" }).runInContext(ctx);
  return ctx;
}

test("exampleValueFromPlaceholder strips the e.g. prefix off a real address", () => {
  const { fromPh } = loadTabFillExample();
  assert.equal(fromPh("e.g. 1200 W Industrial Blvd, Dallas, TX"), "1200 W Industrial Blvd, Dallas, TX");
  assert.equal(fromPh("E.G. 4500 Commerce St, Phoenix, AZ"), "4500 Commerce St, Phoenix, AZ");
  assert.equal(fromPh("  e.g.  15 Enterprise Pkwy, Columbus, OH"), "15 Enterprise Pkwy, Columbus, OH");
});

test("exampleValueFromPlaceholder refuses a placeholder that is not an example", () => {
  const { fromPh } = loadTabFillExample();
  assert.equal(fromPh("Property address"), "");
  assert.equal(fromPh("City, ST or 5-digit zip"), "");
  assert.equal(fromPh(""), "");
  assert.equal(fromPh(null), "");
});

test("Tab on an empty field accepts the current example; anything else leaves Tab alone", () => {
  const { tabFill } = loadTabFillExample();
  const ph = "e.g. 1200 W Industrial Blvd, Dallas, TX";
  const addr = "1200 W Industrial Blvd, Dallas, TX";
  assert.equal(tabFill({ key: "Tab" }, "", ph), addr);
  assert.equal(tabFill({ key: "Tab" }, "   ", ph), addr, "whitespace-only is still empty");
  assert.equal(tabFill({ key: "Tab" }, "12", ph), "", "already typing: Tab must move on");
  assert.equal(tabFill({ key: "Tab", shiftKey: true }, "", ph), "", "Shift+Tab is back, not accept");
  assert.equal(tabFill({ key: "Enter" }, "", ph), "");
  assert.equal(tabFill({ key: "Tab" }, "", "Property address"), "", "non-example placeholder is not a fill");
});

test("the address field and the shared-report lock field both wire Tab-to-fill", () => {
  const fn = html.match(/function bindTabFillExample\(input\)[\s\S]*?\n  \}/);
  assert.ok(fn, "index.html must define bindTabFillExample()");
  assert.match(fn[0], /preventDefault\(\)/);
  assert.match(fn[0], /tabFillExample\(/);
  assert.match(fn[0], /dispatchEvent\(new Event\("change"/);
  assert.match(html, /bindTabFillExample\(document\.getElementById\("address"\)\)/);
  assert.match(html, /bindTabFillExample\(document\.getElementById\("lockAddress"\)\)/);
  // Tab-fill of a rotating example must also set that building's type, or
  // the hidden select stays Industrial and the visitor cannot tell.
  assert.match(fn[0], /exampleTypeForPlaceholder/);
  assert.match(fn[0], /input\.id === "address"/);
  assert.match(fn[0], /typeResolution = "explicit"/);
});

test("every rotating address example names a real property type", () => {
  const m = html.match(/const ADDRESS_EXAMPLES = \[([\s\S]*?)\];/);
  assert.ok(m, "ADDRESS_EXAMPLES must still be a list");
  const types = [...m[1].matchAll(/type:\s*"([^"]+)"/g)].map((x) => x[1]);
  assert.ok(types.length >= 5, "each example needs a type; found " + types.length);
  const allowed = new Set(["Industrial", "Office", "Retail", "Multifamily", "Land", "Residential"]);
  for (const t of types) assert.ok(allowed.has(t), t + " is not a property type");
  assert.ok(new Set(types).size >= 2, "examples must not all be the same class");
});

test("exampleTypeForPlaceholder maps a rotating placeholder to its type", () => {
  const fromPh = html.match(/function exampleValueFromPlaceholder\(placeholder\) \{[\s\S]*?\n  \}/);
  const typeFor = html.match(/function exampleTypeForPlaceholder\(placeholder, examples\) \{[\s\S]*?\n  \}/);
  assert.ok(fromPh && typeFor, "could not find example helpers in index.html");
  const ctx = vm.createContext({});
  new vm.Script(typeFor[0] + "\n;this.typeFor = exampleTypeForPlaceholder;",
    { filename: "index.html" }).runInContext(ctx);
  const examples = [
    { ph: "e.g. 1200 W Industrial Blvd, Dallas, TX", type: "Industrial" },
    { ph: "e.g. 2300 Peachtree Rd NE, Atlanta, GA", type: "Office" },
  ];
  assert.equal(ctx.typeFor("e.g. 2300 Peachtree Rd NE, Atlanta, GA", examples), "Office");
  assert.equal(ctx.typeFor("E.G. 1200 W Industrial Blvd, Dallas, TX", examples), "Industrial");
  assert.equal(ctx.typeFor("Property address", examples), "");
});

test("Address Explorer chips show a type and Find addresses does not send the form's", () => {
  const start = html.indexOf("async function findAddresses");
  const end = html.indexOf("link.addEventListener(\"click\"", start);
  assert.ok(start >= 0 && end > start, "findAddresses / explore link click moved");
  const fn = html.slice(start, end);
  assert.match(fn, /URLSearchParams/);
  assert.match(fn, /typeof opts\.type === "string"/);
  assert.match(fn, /if \(typeFilter\) qs\.set\("type", typeFilter\)/);
  assert.doesNotMatch(fn, /propertyType"\)\.value/);
  assert.match(html, /typeTag\.textContent = a\.type/);
  assert.match(html, /addrExplore\.v3/);
  assert.match(html, /findAddresses\(deepType \? \{ type: deepType \} : undefined\)/);
  assert.match(html, /btn\.addEventListener\("click", \(\) => findAddresses\(\)\)/);
});

test("the form does not ask you to pick a property type before you have an address", () => {
  const start = html.indexOf("function renderTypeStatus");
  const end = html.indexOf("function addrTypeStore");
  assert.ok(start >= 0 && end > start, "renderTypeStatus / addrTypeStore moved");
  const fn = html.slice(start, end);
  assert.match(fn, /if \(typeResolution === null\) return;/);
  assert.doesNotMatch(fn, /chosen when you run the report/);
  assert.doesNotMatch(fn, /pick it now/);
  assert.match(fn, /makeTypeChangeButton\(\)/);
  // The confirm dialog is still the place an unresolved type is asked.
  assert.match(html, /if \(typeResolution === null\) \{\s*showConfirmTypeButtons\(null\);/);
});

test("once pins settle, the hero re-runs so distance weighting actually moves the range", () => {
  const fn = html.match(/function refreshDistances\(\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, "index.html must define refreshDistances()");
  assert.match(fn[0], /renderOwnerHero\(currentParsed, currentMeta\)/);
  assert.match(html, /farther away/);
  assert.match(html, /nearby/);
});

test("comp table marks are words, not gray footnote glyphs", () => {
  assert.match(html, /\.comp-mark \{/);
  assert.match(html, /function appendCompMark\(/);
  assert.match(html, /id="compMarksLegend"/);
  assert.match(html, /appendCompMark\(cell, "calc"/);
  assert.match(html, /appendCompMark\(cell, "size"/);
  assert.match(html, /appendCompMark\(cell, "adj"/);
  assert.match(html, /appendCompMark\(dd, "calc"/);
  assert.match(html, /appendCompMark\(dd, "size"/);
  assert.match(html, /appendCompMark\(dd, "adj"/);
  assert.doesNotMatch(html, /sup\.textContent = "[†‡§]"/);
  assert.match(html, /adj in the table shows each indexed figure/);
  assert.match(html, /less \(size in the table\)/);
});

test("the type chip is followed by the table's own comp count, never a bare digit", () => {
  const start = html.indexOf("function metaParts(meta)");
  const end = html.indexOf("function selectedLookbackMonths");
  assert.ok(start >= 0 && end > start, "metaParts / selectedLookbackMonths moved");
  const fn = html.slice(start, end);
  assert.match(fn, /currentComps\.length/);
  assert.match(fn, /n \+ " comps"/);
  assert.match(fn, /"Note: " \+ note/);
  assert.match(html, /function renderReportMeta\(/);
  assert.match(html, /renderReportMeta\(currentMeta\)/);
});

test("the settings panel has a place to put a profile photo", () => {
  assert.match(html, /id="acctMenuPhoto"/);
  assert.match(html, /id="acctMenuInitial"/);
  assert.match(html, /id="deskAvatarFile"/);
  // Change photo moved from the account dropdown into the settings panel
  // (2026-08-23) and Remove followed it there when the workspace header's
  // profile cluster went (2026-08-29); both drive the same hidden
  // #deskAvatarFile input and the same pipeline.
  assert.match(html, /id="settingsAvatarBtn"/);
  assert.match(html, /id="settingsAvatarRemove"/);
  assert.match(html, /function applyAvatarUI\(/);
  assert.match(html, /function readAvatarFile\(/);
  assert.match(html, /\/api\/account\/avatar/);
});

test("the loading ninja is a two-frame runner that freezes for reduced motion and on done", () => {
  // The 20-60s wait used to show an 18px blob hopping 2.5px on the bar.
  // The replacement has to keep reading as a ninja (body + red band classes,
  // still the only mascot on the site) and must not keep jogging after
  // "Report ready!" or under prefers-reduced-motion.
  assert.match(html, /id="loadingNinja"/);
  assert.match(html, /class="ninja-run-a"/);
  assert.match(html, /class="ninja-run-b"/);
  assert.match(html, /class="ninja-body"/);
  assert.match(html, /class="ninja-band"/);

  const cssStart = html.indexOf("/* Loading card:");
  const cssEnd = html.indexOf("#loadingHeadline");
  assert.ok(cssStart !== -1 && cssEnd > cssStart, "loading-ninja CSS block moved");
  const css = html.slice(cssStart, cssEnd);
  assert.match(css, /translateX\(-85%\)/);
  assert.match(css, /translateY\(-1px\)/);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /animation:\s*none\s*!important/);
  assert.match(css, /\.loading-ninja\.done/);
  assert.ok(!/ninjaJog/.test(css), "old ninjaJog bounce must not remain");
  assert.ok(!/translateY\(-2\.5px\)/.test(css), "old 2.5px hop must not remain");

  const show = html.match(/function showLoadingCard\([\s\S]*?\n  \}/)[0];
  const complete = html.match(/function completeLoadingCard\(\) \{[\s\S]*?\n  \}/)[0];
  const hide = html.match(/function hideLoadingCard\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(complete, /classList\.add\("done"\)/);
  assert.match(show, /classList\.remove\("done"\)/);
  assert.match(hide, /classList\.remove\("done"\)/);
});

// ---------------------------------------------------------------------------
// The two lines that tell a reader what the number can't see: the unexplained
// gain since the subject's own last sale, and the condition spread the
// weighting can't explain away. Both are copy over VALUATION math, so these
// pin the wiring and the wording, not the arithmetic (valuation.test.js owns
// that).
// ---------------------------------------------------------------------------

test("the unexplained-gain line is present and wired into the hero", () => {
  assert.match(html, /id="ownerImproved"/);
  assert.match(html, /function renderSubjectImproved\(/);
  assert.match(html, /renderSubjectImproved\(parsed, meta\)/);
});

test("the unexplained-gain line names physical work only on a house", () => {
  const src = html.match(/  function renderSubjectImproved\(parsed, meta\) \{[\s\S]*?\n  \}/);
  assert.ok(src, "could not find renderSubjectImproved in index.html — was it renamed?");
  const V = require("../valuation");
  const made = {};
  const stubEl = () => ({
    textContent: "", classList: { add() {}, remove() {} },
    appendChild(n) { this.textContent += n.text; },
  });
  const ctx = vm.createContext({
    document: {
      getElementById(id) { return (made[id] = made[id] || stubEl()); },
      createTextNode: (text) => ({ text }),
    },
    askingRangeFrom: () => ({ min: 700000, max: 700000 }),
    unexplainedGain: V.unexplainedGain,
    numericValue: V.numericValue,
    trendPctOf: () => 6,
    asOfOf: () => Date.parse("2026-08-16"),
    formatUsd: (v) => "$" + Math.round(v).toLocaleString("en-US"),
  });
  new vm.Script(src[0] + "\n;this.fn = renderSubjectImproved;", { filename: "index.html" }).runInContext(ctx);
  const parsed = { subject_last_sale: { date: "June 2021", price: "$400,000" } };

  ctx.fn(parsed, { type: "Residential" });
  const house = made.ownerImproved.textContent;
  assert.match(house, /\$540,000 today/);
  assert.match(house, /\$160,000 above that \(30%\)/);
  assert.match(house, /work was done since/);
  // The disclaimer is the point of the line: a dollar figure under a valuation
  // reads as part of it unless this says otherwise.
  assert.match(house, /not in the range above/);

  made.ownerImproved = null;
  ctx.fn(parsed, { type: "Office" });
  const office = made.ownerImproved.textContent;
  // On commercial the same gap is as often lease-up as renovation, so the
  // sentence must not assert physical work.
  assert.match(office, /improved or its income grew since/);
  assert.doesNotMatch(office, /work was done since/);
});

test("the condition-spread clause rides the Residential trust line", () => {
  const i = html.indexOf('Residential sales mostly live in the MLS');
  assert.ok(i > 0, "could not find the Residential trust-line block");
  const block = html.slice(i, i + 2600);
  assert.match(block, /conditionSpread\(currentPsfBand, subjSFMid\)/);
  assert.match(block, /mostly condition and finish, which this estimate can't see/);
  // It reads the band the chips and scatter read, never a hardcoded percentage
  // standing in for one — that constant would be the only figure in the hero
  // with no source behind it.
  assert.doesNotMatch(block, /10-20%|10 to 20%/);
});

test("the unexplained-gain line is hidden during streaming assembly", () => {
  // Same trap ownerScatter carries: assembly puts a counts-only hero on screen
  // a minute before renderResults repaints, so a line left out of this list
  // hangs the PREVIOUS report's dollar figure under the next report's
  // placeholder.
  const i = html.indexOf('["widenSearchWrap", "ownerScatter"');
  assert.ok(i > 0, "could not find beginAssembly's hidden list");
  const list = html.slice(i, i + 260);
  assert.match(list, /"ownerImproved"/);
  // The mechanics panel carries the same hazard: left out, the previous
  // report's "How this range is calculated" hangs under the next report's
  // placeholder hero.
  assert.match(list, /"ownerTrustHowWrap"/);
});

// ---------------------------------------------------------------------------
// The trust line is two halves: property-specific warnings stay visible,
// mechanics collapse. Measured 2026-08-16, the combined line ran 1,034
// characters of 12px grey and buried the condition sentence ninth of nine.
// ---------------------------------------------------------------------------

test("mechanics are routed to the collapsed half, not the visible line", () => {
  assert.match(html, /id="ownerTrustHowWrap"/);
  assert.match(html, /id="ownerTrustHow"/);
  assert.match(html, /id="ownerTrustHowBtn"/);
  // The weighting note and the MLS caveat are the two mechanics. Neither may
  // be concatenated into #ownerTrust: the visible half is for notes specific
  // to THIS property, and the MLS sentence is identical on every house report.
  const body = html.slice(html.indexOf("function renderOwnerHero("), html.indexOf("function sellTodayEstimate("));
  // Assignment or append only — `if (trustEl.textContent) mechanics.push(...)`
  // is the correct routing and must not trip this.
  assert.doesNotMatch(body, /trustEl\.textContent\s*\+?=[^;]*weighNote/);
  assert.doesNotMatch(body, /trustEl\.textContent\s*\+?=[^;]*Residential sales mostly live in the MLS/);
  assert.match(body, /mechanics\.push\("Residential sales mostly live in the MLS/);
  // Routed into the mechanics array, and only when a trust line actually
  // rendered — an explanation of the weighting with no range above it explains
  // nothing. (unshift vs push is ordering, not routing; don't pin the method.)
  assert.match(body, /if \(trustEl\.textContent\) mechanics\.(un)?shift\([^)]*weighNote[^)]*\)/,
    "routing, not wording: the note may now be chosen per branch, but it still "
    + "goes to the mechanics array and still only when a trust line rendered");
});

test("the collapsed half is forced open on paper and in the PNG", () => {
  // An export is the copy that gets forwarded to a client, so it must not be
  // the one version of the report whose weighting is unexplained. Two separate
  // mechanisms because html2canvas ignores @media print.
  const printBlock = html.slice(html.indexOf("@media print {"), html.indexOf("@media print {") + 2000);
  assert.match(printBlock, /#ownerTrustHow \{ display: block !important; \}/);
  const clone = html.slice(html.indexOf("onclone: (doc) =>"), html.indexOf("onclone: (doc) =>") + 1400);
  assert.match(clone, /#ownerTrustHow \{ display: block !important; \}/);
  // The toggle itself must NOT survive into either — a button in a PNG is
  // furniture that cannot be clicked.
  assert.match(html, /id="ownerTrustHowBtn"[\s\S]{0,200}?no-print no-capture/);
});

test("the agent-intro pointer is screen-only", () => {
  // #bovCtaWrap is no-print and is dropped by html2canvas's ignoreElements, so
  // a printed or captured report carrying "the button below" would point at a
  // button that is not on the page.
  const i = html.indexOf('cta.className = "no-print no-capture"');
  assert.ok(i > 0, "the CTA pointer must carry no-print no-capture");
  // Pin that it POINTS at the on-page control, not the exact phrasing.
  assert.match(html.slice(i, i + 400), /cta\.textContent = " A local agent below/);
  // The sentences that stay in both media make no reference to a control.
  assert.match(html, /can't see without someone walking the property/);
  assert.match(html, /half of the range is the fairer read/);
});

// ---------------------------------------------------------------------------
// A leases-only report answers a lease question (2026-08-21).
//
// Before this, a "Leases only" search put three dashes under Low / Likely /
// High, said "No priced sale comps came back in this window", and offered a
// button to re-run the whole thing as SALES. Every part of that was the
// product telling somebody their question was the wrong one, and it cost a
// billed search to find out.
// ---------------------------------------------------------------------------
test("a leases-only report headlines the rent range, from the market pages' own function", () => {
  const body = html.slice(html.indexOf("function renderOwnerHero("), html.indexOf("function sellTodayEstimate("));
  // Reached, not re-implemented. The whole point of serving the module to the
  // browser is that this stays the only copy of the parse.
  assert.match(body, /MARKETSNAP\.rentFromComps\(leaseComps\)/);
  assert.match(body, /MARKETSNAP\.leaseRentPsfYr\(c\)/);
  assert.match(body, /MARKETSNAP\.isLease\(c\)/);
  // A second copy would look exactly like this.
  assert.doesNotMatch(body, /\/\s*sf\s*\?\/\s*yr\/i/i,
    "a rate parse in the hero is a second answer to monthly-vs-annual");

  // Gated on the SEARCH, so a sales report that came back empty still says so
  // and still offers the wider re-run.
  assert.match(body, /meta\.txFocus === "leases"/);
  // Curated like the sale side: excluding a comp has to move this range too.
  assert.match(body, /valuationComps\(\)\.filter\(\(c\) => MARKETSNAP\.isLease\(c\)\)/);

  // A rent is not a value. lastValuation feeds the asking-price check, the BOV
  // and a portfolio save, all of which mean dollars of building.
  // Bounded from the branch to the give-up branch that follows it. An
  // indexOf on the dashes would find the NOI branch's copy, further up.
  const start = body.indexOf("} else if (leaseRent) {");
  const branch = body.slice(start, body.indexOf("\n    } else {", start));
  assert.ok(branch.length > 200, "could not bound the lease branch");
  assert.doesNotMatch(branch, /lastValuation\s*=/,
    "a $/SF/yr rent written into lastValuation would be read downstream as a price");
  assert.doesNotMatch(branch, /currentPsfBand\s*=/);
  // And the sales-only rescue button belongs to the branch below this one.
  assert.doesNotMatch(branch, /widenWrap\.classList\.remove/);
  assert.doesNotMatch(branch, /txFocus: "sales"/);

  // The unit is on the tiles. "$12.50" under a label reading "Likely", with
  // the unit only in grey at the top right, is a number that travels.
  assert.match(branch, /per SF\/yr/);
  // Cents, not whole dollars: heroRound would flatten a real spread to none.
  assert.match(branch, /minimumFractionDigits: 2/);
  assert.doesNotMatch(branch, /fmtTotal\(leaseRent\.median\)/);
  // Under-claiming below four, since rentFromComps interpolates quartiles at
  // any count and has no `trimmed` flag to lean on.
  assert.match(branch, /n < 4/);
});

test("the hero quotes the market's own basis, off one annual figure", () => {
  // The plan's acceptance clause: "$/SF/yr, or /mo where the market quotes
  // monthly - the vault's rent_basis lesson". The lesson is BOTH halves: one
  // canonical annual figure (broker-vault 029, because a book holding two
  // bases quotes three rents for one lease), displayed in the basis the market
  // actually uses.
  const body = html.slice(html.indexOf("function renderOwnerHero("), html.indexOf("function sellTodayEstimate("));
  const start = body.indexOf("} else if (leaseRent) {");
  const branch = body.slice(start, body.indexOf("\n    } else {", start));

  assert.match(branch, /MARKETSNAP\.leaseQuoteBasis\(leaseComps\) === "monthly"/,
    "the basis is read off the comps, not guessed and not taken from the address");
  // Divided for DISPLAY only. The band, the scatter and the annual translation
  // all still read the same annual figure.
  assert.match(branch, /formatUsd\(v \/ perDiv/);
  assert.doesNotMatch(branch, /leaseRent\.(low|median|high)\s*\/\s*12/,
    "dividing the band itself would leave two canonical figures");
  assert.doesNotMatch(branch, /rentFromComps[^\n]*12/);

  // Unit follows the basis everywhere it appears: tiles, chart, chart legend.
  assert.match(branch, /monthlyBasis \? "per SF\/mo" : "per SF\/yr"/);
  assert.match(branch, /monthlyBasis \? "\/SF\/mo" : "\/SF\/yr"/);
  assert.match(branch, /fmt: \(v\) => rate\(v\) \+ unitSuffix/);
  assert.doesNotMatch(branch, /"\$\/SF\/yr"/,
    "a hardcoded annual unit anywhere in this branch is the monthly market reading a number nobody says");

  // The cost translation stays a YEAR figure in both bases — it is the cost of
  // a lease year and it says so, so it cannot be read as a monthly bill.
  assert.match(branch, /a year, before any pass-throughs/);
});

test("a leases-only report says so at both heading seams, and when it has no range", () => {
  // The heading is set TWICE — once by beginAssembly when the search starts,
  // once by renderOwnerHero when it lands — because assembly puts the hero on
  // screen a minute before the real render repaints it. Worded in one place or
  // a leases-only search sits under "What This Building Is Worth" for that
  // whole minute and then flips.
  const fn = html.match(/function setHeroTitle\(type, txFocus\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, "could not bound setHeroTitle");
  assert.match(fn[0], /txFocus === "leases" \? "Rents For" : "Is Worth"/);
  assert.match(html, /setHeroTitle\(propertyTypeSel\.value, document\.getElementById\("txFocus"\)\.value\)/);
  assert.match(html, /setHeroTitle\(meta\.type, meta\.txFocus\)/);

  // And the branch that CANNOT build a range is the other half of the same
  // bug: one priced lease used to be reported as "No priced sale comps came
  // back in this window" with a button offering a sales-only re-run.
  const body = html.slice(html.indexOf("function renderOwnerHero("), html.indexOf("function sellTodayEstimate("));
  assert.match(body, /basisEl\.textContent = wantLeases/,
    "the lease case has to be read before the sale-flavoured answers, which are all 0 here");
  assert.match(body, /no rent range to build/);
  assert.match(body, /a rent range needs at least two/);
  assert.match(body, /Not enough included lease comps/);
  // The re-run keeps the question and widens the window.
  assert.match(body, /const focus = wantLeases \? "leases" : "sales"/);
  assert.match(body, /txFocus: focus/);
  assert.doesNotMatch(body, /txFocus: "sales"/,
    "offering a leases-only search a sales-only re-run is the wrong-question failure again");
});

test("nothing under a rent range still says 'sales'", () => {
  // Found by rendering one, not by reading the diff. The rent branch was
  // correct and the furniture around it was not: the scatter caption said
  // "5 sale comps" and the disclaimer said "from recent comparable sales",
  // both directly under a $/SF/yr band.
  const body = html.slice(html.indexOf("function renderOwnerHero("), html.indexOf("function sellTodayEstimate("));
  const start = body.indexOf("} else if (leaseRent) {");
  const branch = body.slice(start, body.indexOf("\n    } else {", start));
  assert.match(branch, /compNoun: "lease comps"/);
  assert.match(branch, /comparable leases/);

  // The noun is a parameter with the sale wording as its default, so every
  // existing caller keeps its copy without being touched.
  assert.match(html, /\$\{o\.compNoun \|\| "sale comps"\}/);

  // And it is reset on EVERY render, not just set by the branch that needs it.
  // renderOwnerHero runs again on every subject-field edit, so a report that
  // switched branches would otherwise keep the previous branch's noun — which
  // is exactly what happened the first time, rendering a lease report and then
  // a sale one in the same tab.
  assert.match(body, /estimateNoteEl\.textContent = "Automated estimate from recent comparable sales\. "/);
  const resetAt = body.indexOf("estimateNoteEl.textContent");
  assert.ok(resetAt > 0 && resetAt < start,
    "the default has to be assigned above the branch chain, or it cannot be a reset");
  assert.match(html, /id="ownerEstimateNote"/);
});

test("a lease report says which rate its $/SF figures are", () => {
  // The hero may quote per MONTH (leaseQuoteBasis) while the table and the
  // market tile hold the annual figure, so an unlabelled 13.5 sitting under a
  // headline of $1.18 is the one number on the page a reader could take for a
  // monthly rate and be 12x out.
  const start = html.indexOf("  const BASE_COLUMNS = [");
  const at = html.indexOf("  function columnsForType(type, txFocus) {", start);
  const end = html.indexOf("\n  }", at);
  assert.ok(start >= 0 && at > start && end > at, "could not bound columnsForType");
  const ctx = vm.createContext({});
  new vm.Script(html.slice(start, end + 4) + "\n;this.columnsForType = columnsForType;",
    { filename: "index.html" }).runInContext(ctx);

  const sale = ctx.columnsForType("Industrial", "sales");
  const lease = ctx.columnsForType("Industrial", "leases");
  const labelOf = (cols) => cols.find((c) => c.key === "price_per_sqft").label;
  assert.equal(labelOf(sale), "$/SF");
  assert.equal(labelOf(lease), "$/SF/yr");

  // LABEL ONLY, and nothing else moves. The figures are deliberately not
  // converted to match the hero: this column is shared with sale reports and
  // feeds sorting and the exports, and a column meaning different things on
  // different reports is the two-bases hazard broker-vault.js refuses to take
  // on. So the two column sets must be identical in every other respect.
  assert.deepEqual(lease.map((c) => c.key), sale.map((c) => c.key),
    "the transaction focus may relabel a column, never add, drop or reorder one");
  for (let i = 0; i < sale.length; i++) {
    if (sale[i].key === "price_per_sqft") continue;
    assert.deepEqual(lease[i], sale[i], `${sale[i].key} changed on a lease report`);
  }

  // A copy is relabelled, not BASE_COLUMNS itself — otherwise the first lease
  // report would leave "$/SF/yr" on every sale report after it, in the same
  // browser session.
  assert.equal(labelOf(ctx.columnsForType("Industrial", "sales")), "$/SF",
    "a lease report leaked its label into the next sale report");

  // Every render site has to pass the focus or the label never appears. Bare
  // mentions in prose are not calls, so require a real first argument.
  const calls = (html.match(/columnsForType\([a-zA-Z][^)]*\)/g) || [])
    .filter((c) => !c.startsWith("columnsForType(type"));
  assert.ok(calls.length >= 3, `expected every render site to call it, saw ${calls.length}`);
  for (const c of calls) {
    assert.match(c, /txFocus/, `${c} does not pass the transaction focus`);
  }

  // And the market tile, which sits inches under the hero.
  assert.match(html, /meta\.txFocus === "leases" \? "Market Avg \$\/SF\/yr" : "Market Avg \$\/SF"/);
});

test("the mechanics half describes the math that actually ran", () => {
  // Worse than the wrong-noun copy bugs, and found the same way — by rendering
  // one. The mechanics line explained the headline using compWeight and the
  // trend index, and the rent range applies NEITHER: rentFromComps takes plain
  // unweighted quartiles. That is not odd phrasing, it is untrue.
  const body = html.slice(html.indexOf("function renderOwnerHero("), html.indexOf("function sellTodayEstimate("));

  // Chosen off a flag SET INSIDE the branch, never derived from leaseRent
  // being non-null: a leases-only search where somebody typed an NOI and a cap
  // rate still leads with the income approach, and would then be described by
  // the wrong sentence.
  assert.match(body, /let leaseHero = false;/);
  assert.match(body, /\} else if \(leaseRent\) \{\n      leaseHero = true;/);
  // Three maths now, three sentences: the net-lease range (2026-11-23) is not
  // the weighted $/SF band either, so it is asked first.
  assert.match(body, /mechanics\.(un)?shift\(netLeaseHero \? netLeaseWeighNote : leaseHero \? leaseWeighNote : weighNote\)/);
  assert.match(body, /let netLeaseHero = false;/);
  assert.match(body, /if \(nl && nl\.values\) \{\n      netLeaseHero = true;/);
  assert.match(body, /\} else if \(nl\) \{[\s\S]{0,500}netLeaseHero = true;/);
  assert.match(body, /const netLeaseWeighNote = "Every sale comp that stated a cap rate counts the same here/);
  assert.doesNotMatch(body, /leaseHero = leaseRent/, "that would describe a branch that did not render");

  // The MLS sentence is a claim about SALE comp coverage (MLS, a CMA and an
  // appraisal are all sale-price instruments), so it is omitted on a rent
  // range rather than reworded — there is no true lease version of it.
  assert.match(body, /if \(!leaseHero\) mechanics\.push\("Residential sales mostly live in the MLS/);

  // And the lease sentence says what did happen, including the annualization,
  // because a reader in a monthly market is looking at a converted number.
  assert.match(body, /const leaseWeighNote = /);
  assert.match(body, /converted to a year before it is taken/);
});

test("a lease report asks for the lead in lease words, and still stores a bov", () => {
  // "Get a free Broker Opinion of Value / Want a real number?" sitting under a
  // rent range offers a SALE price and reads as the report disowning the figure
  // it just published. Same fix as the Residential branch, and the same rule:
  // the words change, the lead does not.
  const fn = html.match(/function bovCopy\(meta\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, "could not bound bovCopy");
  assert.match(fn[0], /\(meta && meta\.txFocus\) === "leases"/);
  assert.match(fn[0], /button: "Talk to a local leasing broker"/);
  // Bounded to the lease branch itself. Slicing to the end of bovCopy would
  // run straight into the DEFAULT return, which is where "Want a real number"
  // correctly still lives.
  const leaseStart = fn[0].indexOf('txFocus) === "leases"');
  const leaseBranch = fn[0].slice(leaseStart, fn[0].indexOf("\n    return {", leaseStart));
  assert.ok(leaseBranch.length > 200, "could not bound the lease branch");
  assert.doesNotMatch(leaseBranch, /Want a real number/,
    "the lease branch must not carry the sale-price line it exists to replace");
  assert.doesNotMatch(leaseBranch, /Broker Opinion of Value/,
    "a rent range must not be answered with an offer of a sale price");

  // ORDER: Residential is read FIRST. A house that rents is a Residential
  // report, and the trust line's screen-only pointer ("A local agent below can
  // confirm it") is Residential-only and names that button by its noun — so a
  // lease branch above it would say agent above and leasing broker below,
  // which is the drift that block's own ⚠ warns about.
  const resAt = fn[0].indexOf('=== "Residential"');
  const leaseAt = fn[0].indexOf('=== "leases"');
  assert.ok(resAt > 0 && leaseAt > resAt,
    "the Residential branch must be read before the leases one");
  assert.match(html, /A local agent below can confirm it/);

  // The lead is unchanged, which is the whole point: the broker inbox, the
  // coverage-gated intro and the BOV tracker all key on this string.
  assert.match(html, /bovCtaBtn"\)\.addEventListener\("click", \(\) => openLeadModal\("bov"\)\)/);
  assert.doesNotMatch(fn[0], /source:/, "bovCopy words the ask; it does not route the lead");
});

test("the browser can actually reach MARKETSNAP", () => {
  // The script tag and the allowlist entry are two halves of one thing: the
  // hero throws on a leases-only report without the tag, and the tag 404s
  // without the entry. maxAge 0 for valuation.js's reason — a cached copy
  // against a newer index.html is the failure nobody detects.
  assert.match(html, /<script src="\/market-snapshot\.js"><\/script>/);
  const serverSrc = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "..", "server.js"), "utf8");
  assert.match(serverSrc,
    /"\/market-snapshot\.js": \{ file: "market-snapshot\.js", type: "text\/javascript; charset=utf-8", maxAge: 0 \}/);
});

test("the mechanics toggle is registered once, not per render", () => {
  // renderOwnerHero runs on every render and every subject-field edit; an
  // addEventListener in there would stack handlers until one click fired the
  // toggle a dozen times.
  const body = html.slice(html.indexOf("function renderOwnerHero("), html.indexOf("function sellTodayEstimate("));
  assert.doesNotMatch(body, /ownerTrustHowBtn"\)\.addEventListener/);
  assert.match(html, /document\.getElementById\("ownerTrustHowBtn"\)\.addEventListener\("click"/);
});

test("the condition steer yields to a listing that disagrees with it", () => {
  // Seen only by rendering a report: listed at $700,000 against a $1,050,000
  // estimate, askFit said "50% below this estimate ... the comps are probably a
  // pricier pocket" (our number may be high) and conditionFit then said "the
  // upper half of the range is the fairer read". The paragraph argued with
  // itself. The listing is a hard fact about this property; the condition steer
  // is a comparison against comps, so the listing wins.
  const i = html.indexOf("const contradictsAsk");
  assert.ok(i > 0, "the contradiction guard is gone");
  assert.match(html.slice(i, i + 200), /askGap && askGap\.skewed && fit && askGap\.dir === fit\.dir/);
  // askGap is computed well above this line; if it ever moves below, the guard
  // silently reads undefined and stops suppressing anything.
  assert.ok(html.indexOf("const askGap = askFit(") < i, "askGap must be computed before the guard");
});

test("askFit and conditionFit share one direction vocabulary", () => {
  // The guard is `askGap.dir === fit.dir`. If either function's dir vocabulary
  // drifts — "higher"/"lower", say — the comparison silently never matches and
  // the contradiction comes back with nothing failing.
  const V = require("../valuation");
  const comp = (condition) => ({ transaction: "Sale", condition });
  const up = V.conditionFit("Renovated", [comp("Original"), comp("Original"), comp("Original")]);
  const down = V.conditionFit("Needs work", [comp("Renovated"), comp("Renovated"), comp("Renovated")]);
  assert.equal(up.dir, "above");
  assert.equal(down.dir, "below");
  assert.equal(V.askFit(1000000, 2000000).dir, "above");
  assert.equal(V.askFit(2000000, 1000000).dir, "below");
});

// --- the comp table <-> map hover link (2026-08-19) -----------------------

test("the marker index is module-scoped, so the table can reach a pin", () => {
  // It used to be `const compMarkersByNum = {}` INSIDE renderMap, which is
  // precisely why hovering a row could never do anything to the map: the only
  // handle on a marker died with the call that created it. If this regresses
  // the feature goes silently dead -- setPinLit just stops finding markers,
  // and nothing throws.
  const decl = html.match(/^\s*(const|let|var)\s+compMarkersByNum\s*=/gm) || [];
  assert.equal(decl.length, 1, "compMarkersByNum must be declared exactly once");
  const i = html.indexOf("compMarkersByNum =");
  const renderMapAt = html.indexOf("function renderMap(");
  assert.ok(i < renderMapAt,
    "compMarkersByNum must be declared BEFORE renderMap, not inside it");
});

test("every comp row carries the number its pin carries", () => {
  // data-comp-num is the handle both directions of the link use. The roundel
  // in the cell is not enough: it is inside the row, and the delegated
  // listener needs the identity ON the row it matched.
  assert.match(html, /tr\.dataset\.compNum = comp\._num/);
  assert.match(html, /tr\[data-comp-num\]/);
});

test("the row hover listener is delegated once, not re-attached per render", () => {
  // renderTableBody runs on every sort, filter, exclude and added comp. A
  // listener attached per row, or per render on the body, would stack up
  // dozens deep in one sitting and fire the handler once per copy.
  assert.match(html, /body\.dataset\.mapLinkWired/);
});

test("a re-render clears every lit pin", () => {
  // A row removed from under the cursor -- excluded, filtered out, sorted
  // away -- never fires mouseout, so its pin would stay lit for the rest of
  // the report. renderTableBody clears them all at the top.
  const at = html.indexOf("function renderTableBody(");
  const body = html.slice(at, at + 2500);
  assert.match(body, /setPinLit\(n, false\)/,
    "renderTableBody must clear lit pins before rebuilding rows");
});

test("the pin scale is on the inner dot, never on the Leaflet-positioned element", () => {
  // Leaflet owns .comp-pin's transform for positioning. Animating that makes
  // every lit pin drift off its building as the map pans.
  assert.match(html, /\.comp-pin\.lit \.comp-pin-dot \{[^}]*transform: scale/);
  assert.doesNotMatch(html, /\.comp-pin\.lit \{[^}]*transform:/);
});

test("the Explorer's momentum badge colours exactly the three directions", () => {
  const src = html.match(/const DIR_COLOR = \{[\s\S]*?const dirBadge = \(d\) => \{[\s\S]*?\n      \};/);
  assert.ok(src, "could not find the Explorer's dirBadge — was it renamed or moved?");
  const ctx = vm.createContext({
    escq: (s) => String(s ?? "").replace(/[&<>"']/g, (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch])),
  });
  new vm.Script(src[0] + "\n;this.fn = dirBadge;", { filename: "index.html" }).runInContext(ctx);
  // Tokens, not literals: --green and --red invert in dark mode, so a badge
  // pinned to the light shades would go unreadable on the dark dropdown.
  assert.match(ctx.fn("expanding"), /var\(--green\)[\s\S]*Expanding/);
  assert.match(ctx.fn("flat"), /var\(--ink-mute\)[\s\S]*Flat/);
  assert.match(ctx.fn("contracting"), /var\(--red\)[\s\S]*Contracting/);
  // A market page with no stored read shows nothing at all — most of the pages
  // standing today predate the field, and a fourth "unknown" chip on every one
  // of them would be the loudest thing in the dropdown.
  assert.equal(ctx.fn(undefined), "");
  assert.equal(ctx.fn(""), "");
  assert.equal(ctx.fn("booming"), "");
  // A bare DIR_COLOR[d] lookup would let an inherited key through as a truthy
  // "colour" and print the word into the row.
  assert.equal(ctx.fn("constructor"), "");
  assert.equal(ctx.fn("toString"), "");
});

test("the Explorer badge uses only classes the vendored tailwind.css actually has", () => {
  // index.html has no build step: a utility class missing from the committed
  // tailwind.css silently does nothing, so the badge would render unstyled
  // rather than fail. text-[11.5px], ml-2 and capitalize are all absent from
  // that build today, which is why the badge's size and colour ride in a
  // style attribute instead.
  const css = fs.readFileSync(path.join(__dirname, "..", "tailwind.css"), "utf8");
  const row = html.match(/<a href="\/market\/\$\{escq\(m\.slug\)\}" class="([^"]+)"/);
  assert.ok(row, "could not find the Explorer's covered-market row");
  const badge = html.match(/<span class="(shrink-0[^"]*)" style="color:/);
  assert.ok(badge, "could not find the Explorer's momentum badge span");
  const used = (row[1] + " " + badge[1]).split(/\s+/).filter(Boolean)
    // Interactive variants and the arbitrary text/bg colours already in the
    // row are checked by the same escaped-selector rule below.
    .filter((c) => !c.startsWith("hover:"));
  for (const cls of used) {
    const selector = "." + cls.replace(/([:[\]().%#/,])/g, "\\$1");
    assert.ok(css.includes(selector),
      `class "${cls}" is not in the vendored tailwind.css — regenerate it (see tailwind.config.js) or use an inline style`);
  }
});

test("the nav links server.js injects into the app are styled by the vendored tailwind.css", () => {
  // APP_NAV_LINK_CLASS is a Tailwind class string that lives in server.js and
  // is injected into index.html at the <!--NAV_LINKS--> marker. tailwind.css
  // is purged against index.html ALONE, so those utilities survive only while
  // index.html happens to use them elsewhere — the moment it stops, the
  // Explore menu's links render unstyled and nothing fails.
  //
  // server.js says "#pricingLink, one line above the marker, carries this
  // identical set", and that has ALREADY drifted: Pricing moved out of the
  // dropdown on 2026-08-21 and now carries "hidden hover:text-[#1A2433]".
  // The invariant was prose-only until this test, which is why it went stale
  // without anybody noticing. Checked against the CSS rather than against
  // #pricingLink, because the CSS is what the invariant is actually for.
  const serverSrc = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const m = serverSrc.match(/const APP_NAV_LINK_CLASS = "([^"]+)"/);
  assert.ok(m, "could not find APP_NAV_LINK_CLASS in server.js");

  const css = fs.readFileSync(path.join(__dirname, "..", "tailwind.css"), "utf8");
  for (const cls of m[1].split(/\s+/).filter(Boolean)) {
    const selector = "." + cls.replace(/([:[\]().%#/,])/g, "\\$1");
    assert.ok(
      css.includes(selector),
      `APP_NAV_LINK_CLASS uses "${cls}", which is not in the vendored tailwind.css. ` +
        `Either index.html no longer uses it (regenerate tailwind.css) or the class string ` +
        `needs changing — a server-injected class index.html never mentions is invisible to the purge.`,
    );
  }
});

// ---------------------------------------------------------------------------
// The shop nouns, mirrored (migration 036)
//
// index.html cannot require org-access.js, so the two shops' words exist
// twice: once in the module the server writes emails from, once in the script
// that writes the desk. That is a mirrored constant, which CLAUDE.md and
// Chuck's own trap list name as the way this codebase breaks quietly -- so it
// is mirrored deliberately and pinned here, the way exportReportKey and
// PRO-BILLING-SETUP.md are.
//
// What drift would look like without this: a firm invited as a development
// shop, told by email that its shelf holds land comps, opening a desk that
// says comp sets and BOVs.
// ---------------------------------------------------------------------------
test("index.html's SHOP_COPY is the same map as org-access.js's", () => {
  const ORG = require("../org-access.js");
  const src = html.match(/  const SHOP_COPY = \{[\s\S]*?\n  \};/);
  assert.ok(src, "index.html's SHOP_COPY block is gone or renamed — the mirror is unpinned");
  const ctx = vm.createContext({});
  new vm.Script(src[0] + "\nthis.copy = SHOP_COPY;", { filename: "index.html" }).runInContext(ctx);
  assert.deepEqual(ctx.copy, ORG.SHOP_COPY,
    "the desk and the invite email would describe the same firm differently");
  // Both halves read an unknown kind as broker; SHOP_COPY having a `broker`
  // key is what makes that fallback a value rather than undefined.
  assert.ok(ctx.copy.broker, "the fallback both halves use is missing from the page's map");
});

// --- The seat minimum is mirrored into the buy prompt -----------------------
//
// The same hazard as SHOP_COPY above, with money on it. The seats prompt
// defaults and validates against its own copy of ORG.MIN_SEATS, because
// index.html cannot require the module. Drift is bad in both directions and
// loud in neither: a page minimum BELOW the module's offers a number the
// route then refuses, which reads as a broken Buy button; a page minimum
// ABOVE it quietly stops selling the smallest firm plan that exists.
// ---------------------------------------------------------------------------
test("index.html's seat minimum is org-access.js's MIN_SEATS", () => {
  const ORG = require("../org-access.js");
  const m = html.match(/const MIN_SEATS = (\d+);/);
  assert.ok(m, "index.html's MIN_SEATS is gone or renamed — the mirror is unpinned");
  assert.equal(Number(m[1]), ORG.MIN_SEATS,
    "the seats prompt and the checkout route disagree about the smallest firm plan");
});

// --- Development returns card (C6) ------------------------------------------
// renderDevCard is straight-line DOM code: every figure is written with
// getElementById(...).textContent, so a mistyped or renamed id does not throw
// anywhere a person would see — it writes into nothing, and the tile silently
// keeps its "—" forever while the arithmetic behind it is perfectly correct.
// That is the failure this pins.

test("every element renderDevCard writes to exists in the markup", () => {
  const ids = [
    "devCard", "devBasis",
    "devLand", "devHard", "devSoft", "devCont", "devMonths",
    "devTotal", "devTotalSub",
    "devYoc", "devYocSub",
    "devSpread", "devSpreadSub",
    "devIrr", "devIrrSub",
    "devProfit", "devProfitSub",
  ];
  for (const id of ids) {
    assert.ok(html.includes(`id="${id}"`), `renderDevCard writes to #${id}, which index.html does not contain`);
  }
});

test("the dev card's set() helper convention holds: every tile has its Sub sibling", () => {
  // set(id, txt, sub) writes to `id` AND `id + "Sub"`. A tile added without
  // its Sub element loses its explanatory line with no error.
  for (const base of ["devTotal", "devYoc", "devSpread", "devIrr"]) {
    assert.ok(html.includes(`id="${base}"`) && html.includes(`id="${base}Sub"`),
      `${base} is missing its ${base}Sub sibling`);
  }
});

test("dev-returns.js is loaded by the page and served with no caching", () => {
  assert.ok(/<script src="\/dev-returns\.js"><\/script>/.test(html),
    "index.html must load /dev-returns.js — the inline script calls DEVRETURNS");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  // Same rule as /valuation.js: a stale copy against fresh HTML throws where
  // the card renders. The STATIC_FILES entry must carry maxAge: 0.
  const entry = server.match(/"\/dev-returns\.js":\s*\{[^}]*\}/);
  assert.ok(entry, "server.js does not serve /dev-returns.js");
  assert.match(entry[0], /maxAge:\s*0\b/,
    "/dev-returns.js must be served with maxAge: 0, like /valuation.js");
});

test("development costs are private: never sent to the server's search", () => {
  // devCost lives in meta.assumptions beside debt/opex/rentRoll, which
  // /api/share strips and the search body never carries. If a future edit
  // ever puts it in the /api/comps body it would enter the cache key and a
  // stranger's report would be keyed on somebody's construction budget.
  const body = html.match(/JSON\.stringify\(\{\s*address[\s\S]{0,600}?\}\)/g) || [];
  for (const b of body) {
    assert.ok(!/devCost/.test(b), "a development cost reached the /api/comps request body");
  }
});

// --- Collateral Check card ---------------------------------------------------
// One loan read against the hero's Low / Likely / High, for the reader the
// debt card never opens for: a lender on an owner-occupied building, which
// has no NOI. The arithmetic is pinned in test/collateral-check.test.js; what
// is pinned here is the wiring, which fails the way renderDevCard's does (a
// renamed id writes into nothing) plus two rules of its own: it must work
// with no NOI, and it shares its loan with the debt card without ever
// writing a stale box over it.

test("every element renderCollateralCard writes to exists in the markup", () => {
  const ids = [
    "collCard", "collBasis", "collLoan", "collPrice", "collLimit",
    "collLow", "collLowSub", "collLikely", "collLikelySub", "collHigh", "collHighSub",
    "collNeed", "collNeedSub", "collRead",
  ];
  for (const id of ids) {
    assert.ok(html.includes(`id="${id}"`), `the collateral card writes to #${id}, which index.html does not contain`);
  }
});

test("collateral-check.js is loaded by the page and served with no caching", () => {
  assert.ok(/<script src="\/collateral-check\.js"><\/script>/.test(html),
    "index.html must load /collateral-check.js — the inline script calls COLLATERAL");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const entry = server.match(/"\/collateral-check\.js":\s*\{[^}]*\}/);
  assert.ok(entry, "server.js does not serve /collateral-check.js");
  assert.match(entry[0], /maxAge:\s*0\b/, "/collateral-check.js must be served with maxAge: 0, like /valuation.js");
});

test("the collateral card needs no NOI, and the tab's renderer draws it", () => {
  const render = html.match(/function renderCollateralCard\(parsed, meta, resetAssumptions\) \{[\s\S]*?\n  \}/);
  assert.ok(render, "could not bound renderCollateralCard");
  // The debt card opens with `if (!noi || !currentUser)`. This one must not:
  // an owner-occupied building has no NOI, and that reader is who it is for.
  assert.ok(!/noi/i.test(render[0]), "renderCollateralCard gates on an NOI, which is the debt card's rule and the reason this card exists");
  assert.match(render[0], /currentUser \? collateralSummary\(parsed, meta\) : null/, "signed-in only, like the rest of the tab");

  const cluster = html.match(/function renderAnalysisCluster\(parsed, meta, resetAssumptions\) \{[\s\S]*?\n  \}/);
  assert.ok(cluster, "could not bound renderAnalysisCluster");
  assert.match(cluster[0], /const collPrints = renderCollateralCard\(parsed, meta, resetAssumptions\)/);
  // The print-only appendix heading must print for this card alone, or a
  // lender's collateral check lands on paper under no heading at all.
  assert.match(cluster[0], /analysisSeam[\s\S]{0,60}!\(hasNoi \|\| collPrints\)/);
});

test("the collateral card says what it is not", () => {
  // The owner is not a licensed broker or appraiser, and a lender is the one
  // reader for whom "evaluation" is a term of art with its own rules.
  const card = html.match(/<div id="collCard"[\s\S]*?\n        <\/div>/);
  assert.ok(card, "could not bound the collateral card's markup");
  assert.match(card[0], /not an appraisal and not a bank evaluation/);
  assert.match(card[0], /never on shared links/);
});

test("the loan, the price and the limit live in assumptions.debt, which /api/share deletes whole", () => {
  const commit = html.match(/function commitCollateral\(\) \{[\s\S]*?\n  \}/);
  assert.ok(commit, "could not bound commitCollateral");
  const written = [...commit[0].matchAll(/\ba\.(\w+)\.(\w+) = /g)].map((m) => m[1] + "." + m[2]).sort();
  assert.deepEqual(written, ["debt.loanAmount", "debt.ltvLimitPct", "debt.purchasePrice"],
    "a collateral figure stored outside assumptions.debt is not stripped from a shared report");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const list = server.match(/const SHARE_PRIVATE_ASSUMPTIONS = (\[[^\]]*\]);/);
  assert.ok(list, "server.js's list of what a share strips is gone or renamed");
  assert.ok(JSON.parse(list[1]).includes("debt"), "/api/share no longer strips assumptions.debt");
  assert.match(server, /for \(const k of SHARE_PRIVATE_ASSUMPTIONS\) delete safeMeta\.assumptions\[k\];/,
    "POST /api/share no longer applies the list");
  // And none of it rides the search: it would enter the cache key.
  const body = html.match(/JSON\.stringify\(\{\s*address[\s\S]{0,600}?\}\)/g) || [];
  for (const b of body) {
    assert.ok(!/purchasePrice|ltvLimitPct|loanAmount/.test(b), "a loan figure reached the /api/comps request body");
  }
});

test("only a box somebody typed in is read, so a stale box never overwrites the shared loan", () => {
  // The card shares meta.assumptions.debt.loanAmount with the debt card, and
  // its render leaves a FOCUSED box alone. So a box can lag the assumptions
  // while it has focus; a commit that read every box would write that stale
  // figure back over a loan the debt card changed a moment ago. Executed, not
  // scanned: the difference is one `if`.
  const commit = html.match(/function commitCollateral\(\) \{[\s\S]*?\n  \}/);
  assert.ok(commit, "could not bound commitCollateral");
  const boxes = { collLoan: { value: "" }, collPrice: { value: "7,900,000" }, collLimit: { value: "80" } };
  const assumptions = { debt: { loanAmount: 5250000, purchasePrice: null, ltvLimitPct: null } };
  const calls = { persisted: 0, rendered: 0 };
  const ctx = vm.createContext({
    COLLATERAL: require("../collateral-check.js"),
    numericValue: require("../valuation.js").numericValue,
    document: { getElementById: (id) => boxes[id] },
    collDirty: new Set(), collUnread: new Set(), collEditTimer: null,
    clearTimeout: () => {},
    currentParsed: {}, currentMeta: {},
    ensureAssumptions: () => assumptions,
    persistAssumptions: () => { calls.persisted++; },
    renderAnalysisCluster: () => { calls.rendered++; },
  });
  new vm.Script(commit[0] + "\n;this.commit = commitCollateral;", { filename: "index.html" }).runInContext(ctx);

  // The price was typed. The loan box is empty and untouched (it had focus
  // while the debt card set 5.25M), and must be left out of the commit.
  ctx.collDirty.add("collPrice");
  ctx.commit();
  assert.equal(assumptions.debt.loanAmount, 5250000, "an untouched, stale loan box overwrote the debt card's loan");
  assert.equal(assumptions.debt.purchasePrice, 7900000);
  assert.equal(assumptions.debt.ltvLimitPct, null, "an untouched limit box was read");
  assert.equal(ctx.collDirty.size, 0);
  assert.deepEqual(calls, { persisted: 1, rendered: 1 });

  // Leaving a box nobody typed in re-renders (to tidy it) and saves nothing.
  ctx.commit();
  assert.deepEqual(calls, { persisted: 1, rendered: 2 });

  // Shorthand is refused and remembered, so the card can say so.
  boxes.collLoan.value = "1.6M";
  ctx.collDirty.add("collLoan");
  ctx.commit();
  assert.equal(assumptions.debt.loanAmount, null, '"1.6M" must not become a $1.60 loan');
  assert.ok(ctx.collUnread.has("collLoan"));
  // A real figure retires the complaint.
  boxes.collLoan.value = "1,600,000";
  ctx.collDirty.add("collLoan");
  ctx.commit();
  assert.equal(assumptions.debt.loanAmount, 1600000);
  assert.equal(ctx.collUnread.has("collLoan"), false);

  // An emptied limit is "back to the default", stored as null and never 0.
  boxes.collLimit.value = "";
  ctx.collDirty.add("collLimit");
  ctx.commit();
  assert.equal(assumptions.debt.ltvLimitPct, null);
  boxes.collLimit.value = "75";
  ctx.collDirty.add("collLimit");
  ctx.commit();
  assert.equal(assumptions.debt.ltvLimitPct, 75);
});

test("the hero's door to the collateral card shows only when the card does, and never prints", () => {
  // The card sits in the Analysis tab, which held one line of text without
  // an NOI until the card shipped, so a lender reading the value had no
  // reason to open it. The door is a line under the estimate's disclaimer.
  const door = html.match(/<p id="collDoor" class="([^"]*)">[\s\S]*?<\/p>/);
  assert.ok(door, "the door to the Collateral Check is gone from the hero");
  for (const cls of ["hidden", "no-print", "no-capture"]) {
    // #ownerHero is printed and photographed, and the door is navigation. It
    // ships hidden because a signed-out visitor has no card to open.
    assert.ok(door[1].split(/\s+/).includes(cls), `#collDoor must carry ${cls}`);
  }
  assert.match(door[0], /<button id="collDoorBtn" type="button"/);
  // The copy rule: the door offers a check against an ESTIMATE.
  assert.match(door[0], /Check a loan against this estimate/);

  // One writer, keyed on the card itself, so the two cannot disagree.
  const cluster = html.match(/function renderAnalysisCluster\(parsed, meta, resetAssumptions\) \{[\s\S]*?\n  \}/);
  assert.ok(cluster, "could not bound renderAnalysisCluster");
  assert.match(cluster[0],
    /getElementById\("collDoor"\)\.classList\.toggle\("hidden",\s*document\.getElementById\("collCard"\)\.classList\.contains\("hidden"\)\)/);
  assert.equal((html.match(/getElementById\("collDoor"\)/g) || []).length, 1,
    "a second writer of #collDoor can leave the door up with no card behind it");

  // A new search hides it with the rest of the previous report's hero.
  const asm = html.match(/\[("widenSearchWrap"[^\]]*)\]\.forEach\(\(id\) =>\s*document\.getElementById\(id\)\.classList\.add\("asm-hidden"\)\)/);
  assert.ok(asm, "could not find beginAssembly's hero hide list");
  assert.ok(asm[1].includes('"collDoor"'), "the last report's door would hang under the next report's placeholder");

  // The click: open the tab, bring the card up, cursor in the loan box.
  const click = html.match(/getElementById\("collDoorBtn"\)\.addEventListener\("click", \(\) => \{[\s\S]*?\n  \}\);/);
  assert.ok(click, "the door has no click handler");
  assert.match(click[0], /setReportTab\("analysis"\)/);
  assert.match(click[0], /scrollToReportCard\(card\)/);
  assert.match(click[0], /getElementById\("collLoan"\)\.focus\(\{ preventScroll: true \}\)/,
    "a plain focus() scrolls a second time and fights the scroll just asked for");
});

test("a report card is scrolled to by its layout position, clear of the sticky bar", () => {
  // The jump bar and the door share this. It must not measure with
  // scrollIntoView or getBoundingClientRect: a card in a tab that was just
  // shown is mid entrance animation, drawn lower than where it comes to
  // rest, and the first build of the door stopped 12px low, after which the
  // card rose under the bar. Transforms do not move offsetTop.
  const fn = html.match(/function scrollToReportCard\(el\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, "could not bound scrollToReportCard");
  assert.ok(!/scrollIntoView|getBoundingClientRect/.test(fn[0]),
    "scrollToReportCard measures where the card is drawn, which is wrong while it animates in");
  let asked = null;
  const run = (navHeight, reduced) => {
    const ctx = vm.createContext({
      document: { getElementById: (id) => (id === "reportNav" ? { offsetHeight: navHeight } : null) },
      window: {
        scrollTo: (o) => { asked = o; },
        matchMedia: () => ({ matches: reduced }),
      },
    });
    new vm.Script(fn[0] + "\n;this.go = scrollToReportCard;", { filename: "index.html" }).runInContext(ctx);
    // A card 300px into a panel that itself starts 2,000px down the page.
    ctx.go({ offsetTop: 300, offsetParent: { offsetTop: 2000, offsetParent: null } });
  };
  run(40, false);
  assert.deepEqual({ ...asked }, { top: 2300 - 40 - 8, behavior: "smooth" });
  run(0, true);       // no bar on a short report; reduced motion jumps
  assert.deepEqual({ ...asked }, { top: 2300 - 8, behavior: "auto" });
  // And the jump bar goes through it, rather than keeping a copy.
  // (It looks the card up at the click since 2026-11-20: a kept button can
  // outlive the card element it was built beside; test/phone-scroll.test.js.)
  assert.match(html, /b\.addEventListener\("click", \(\) => \{\s*const el = document\.getElementById\(sec\.id\);\s*if \(el\) scrollToReportCard\(el\);/);
});

test("the debt card's loan box follows the shared loan, except where its own contents are newer", () => {
  const debt = html.match(/function renderDebtCard\(parsed, meta, resetAssumptions\) \{[\s\S]*?\n  \}/);
  assert.ok(debt, "could not bound renderDebtCard");
  // Follows the assumptions, so a loan the collateral card changed shows
  // here. NOT while it is focused, NOT while it holds an edit that has not
  // been committed (a render inside the debounce would hand the commit the
  // old figure), and NOT while it holds text that could not be read.
  assert.match(debt[0],
    /if \(document\.activeElement !== inLoan && !debtDirty\.has\("debtLoan"\) && !debtLoanUnread\) \{\s*inLoan\.value = d\.loanAmount > 0/,
    "the debt card's loan box no longer follows the shared loan, or redraws over an edit in flight");
  // A new report starts clean WHETHER OR NOT the card shows for it. The
  // reset sat below the no-NOI return for one commit (Cursor Bugbot, PR
  // #416), so a report with no NOI kept the last report's unreadable "1.6M",
  // its typed-box flags and its pending debounce. Executed: a new report
  // with no NOI, arriving while all three are set.
  const boxes = { debtLoan: { value: "1.6M" }, debtRate: { value: "6.75" }, debtAmort: { value: "25" } };
  const card = { hidden: false, classList: { add(c) { if (c === "hidden") card.hidden = true; } } };
  let cleared = null;
  const ctx = vm.createContext({
    document: { getElementById: (id) => (id === "debtCard" ? card : boxes[id]) },
    currentUser: { id: "u1" }, debtDirty: new Set(["debtLoan", "debtRate"]), debtEditTimer: 41,
    clearTimeout: (t) => { cleared = t; },
  });
  new vm.Script("var debtLoanUnread = true;\n" + debt[0] +
    "\n;this.render = renderDebtCard; this.unread = () => debtLoanUnread;", { filename: "index.html" }).runInContext(ctx);
  ctx.render({}, { subject: { noi: null } }, true);
  assert.equal(card.hidden, true, "the card shows on a report with no NOI");
  assert.equal(ctx.debtDirty.size, 0, "the last report's typed boxes would be committed into this report's loan");
  assert.equal(ctx.unread(), false, "the last report's unreadable loan is still being complained about");
  assert.equal(cleared, 41, "a debounce pending from the last report can still fire into this one");
  assert.deepEqual([boxes.debtLoan.value, boxes.debtRate.value, boxes.debtAmort.value], ["", "", ""],
    "the boxes still hold the last report's figures, which the fill for an NOI typed later would never replace");
  // The collateral card clears its own before it can return early, too.
  const coll = html.match(/function renderCollateralCard\(parsed, meta, resetAssumptions\) \{[\s\S]*?\n  \}/);
  assert.ok(coll, "could not bound renderCollateralCard");
  assert.ok(coll[0].indexOf("collDirty.clear(); collUnread.clear(); clearTimeout(collEditTimer);") <
    coll[0].indexOf("card.classList.add(\"hidden\"); return false;"),
  "the collateral card's reset must come before its early return");
  assert.match(debt[0], /debtLoanUnread \? "type the balance in full, like 2,000,000"/,
    "a balance that could not be read is refused in silence");
  // The collateral card's boxes carry the same guard.
  assert.match(html, /function collBox\(el, text, force\) \{\s*if \(el && \(force \|\| \(document\.activeElement !== el && !collDirty\.has\(el\.id\)\)\)\) el\.value = text;/);
});

test("a debt edit reads only the box that was typed in, and never takes shorthand for a loan", () => {
  // Cursor Bugbot, PR #416, twice. (1) The two cards share one loan, and the
  // debt card used to read ALL THREE of its boxes on every edit: a loan box
  // that had focus while the collateral card changed the loan stayed stale,
  // and the next rate edit wrote the stale figure back. (2) Its loan box was
  // parsed with numericValue, so "1.6M" became a $1.60 loan, which the
  // collateral card then read as 0.0% LTV and "Covered".
  const commit = html.match(/function commitDebt\(\) \{[\s\S]*?\n  \}/);
  const figure = html.match(/function loanFigure\(raw\) \{[\s\S]*?\n  \}/);
  assert.ok(commit && figure, "could not bound commitDebt / loanFigure");
  const V = require("../valuation.js");
  const boxes = { debtLoan: { value: "2,000,000" }, debtRate: { value: "6.75" }, debtAmort: { value: "25" } };
  const assumptions = { debt: { loanAmount: 5000000, ratePct: null, amortYears: 30 } };
  const calls = { persisted: 0, rendered: 0 };
  const ctx = vm.createContext({
    COLLATERAL: require("../collateral-check.js"), numericValue: V.numericValue, isFinite, Boolean, String, Math,
    document: { getElementById: (id) => boxes[id] },
    debtDirty: new Set(), debtLoanUnread: false, debtEditTimer: null, clearTimeout: () => {},
    currentParsed: {}, currentMeta: {},
    ensureAssumptions: () => assumptions,
    persistAssumptions: () => { calls.persisted++; },
    renderAnalysisCluster: () => { calls.rendered++; },
  });
  new vm.Script(figure[0] + "\n" + commit[0] + "\n;this.commit = commitDebt; this.unread = () => debtLoanUnread;", { filename: "index.html" }).runInContext(ctx);

  // The collateral card set the loan to 5.0M while this card's loan box
  // (still showing 2,000,000) had focus. The rate is typed next.
  ctx.debtDirty.add("debtRate");
  ctx.commit();
  assert.equal(assumptions.debt.loanAmount, 5000000, "a rate edit wrote the debt card's stale loan box back over the shared loan");
  assert.equal(assumptions.debt.ratePct, 6.75);
  assert.equal(assumptions.debt.amortYears, 30, "an untouched amortization box was read");
  assert.deepEqual(calls, { persisted: 1, rendered: 1 });

  // Leaving a box nobody typed in re-renders (to bring it level) and saves nothing.
  ctx.commit();
  assert.deepEqual(calls, { persisted: 1, rendered: 2 });

  // A typed loan is read, with or without commas.
  ctx.debtDirty.add("debtLoan");
  ctx.commit();
  assert.equal(assumptions.debt.loanAmount, 2000000);

  // Shorthand is refused, and remembered so the card can say so.
  boxes.debtLoan.value = "1.6M";
  ctx.debtDirty.add("debtLoan");
  ctx.commit();
  assert.equal(assumptions.debt.loanAmount, null, '"1.6M" in the debt card became a loan of $1.60');
  assert.equal(ctx.unread(), true);
  boxes.debtLoan.value = "";
  ctx.debtDirty.add("debtLoan");
  ctx.commit();
  assert.equal(ctx.unread(), false, "an emptied box is not an unreadable one");

  // Amortization is still clamped when it is the box that was typed in.
  boxes.debtAmort.value = "400";
  ctx.debtDirty.add("debtAmort");
  ctx.commit();
  assert.equal(assumptions.debt.amortYears, 30);

  // Both cards commit the moment a box is left, so neither holds an edit
  // for another card's render to land on.
  assert.match(html, /el\.addEventListener\("blur", \(\) => setTimeout\(commitDebt, 0\)\);/);
  assert.match(html, /el\.addEventListener\("blur", \(\) => setTimeout\(commitCollateral, 0\)\);/);
});

test("an income-led report hands the collateral card the hero's own three figures", () => {
  // ⚠ collateralValueRange mirrors renderOwnerHero's income branch. Read off
  // sellTodayEstimate alone it got the midpoint with no ends and told the
  // reader "one value, not a range" under a hero showing three.
  const range = html.match(/function collateralValueRange\(parsed, meta\) \{[\s\S]*?\n  \}/);
  assert.ok(range, "could not bound collateralValueRange");
  const V = require("../valuation.js");
  const ctx = vm.createContext({
    lastValuation: null, numericValue: V.numericValue, heroRound: V.heroRound,
    sellTodayEstimate: () => ({ value: 8602389, source: "income-approach midpoint" }),
  });
  new vm.Script(range[0] + "\n;this.fn = collateralValueRange;", { filename: "index.html" }).runInContext(ctx);
  const parsed = { market_cap_rate_range: { low: "5.8%", high: "6.3%" } };
  const r = ctx.fn(parsed, { subject: { noi: 520000 } });
  // The hero's own lines: noi / capHi, the geometric midpoint, noi / capLo,
  // each through heroRound as fmtTotal does.
  const lo = 520000 / 0.063, hi = 520000 / 0.058;
  assert.equal(r.low, V.heroRound(lo));
  assert.equal(r.likely, V.heroRound(Math.sqrt(lo * hi)));
  assert.equal(r.high, V.heroRound(hi));
  // No market cap range: one figure, never an invented spread.
  const one = ctx.fn({}, { subject: { noi: 520000 } });
  assert.equal(one.low, undefined);
  assert.equal(one.high, undefined);
  assert.equal(one.likely, V.heroRound(8602389));
  // The comp-based range, when the hero has one, wins outright.
  ctx.lastValuation = { low: 8025000, likely: 8325000, high: 8625000, median_psf: 112 };
  const comps = ctx.fn(parsed, { subject: { noi: 520000 } });
  assert.deepEqual([comps.low, comps.likely, comps.high], [8025000, 8325000, 8625000]);
});

// The SECOND mirrored string of the firm panel, and the one with no map to
// hide behind. The browser refuses an unanswered shop question itself rather
// than spending a round trip on it, so the sentence exists twice; the sentence
// also enumerates the shops, so it goes stale the day a kind is added. Pinning
// it to the module's own words is what turns that from a silent drift into a
// failing test (037 is the migration that proved it can happen).
test("index.html refuses the shop question in org-access.js's own words", () => {
  const ORG = require("../org-access.js");
  const expected = ORG.validateShopKind("").error;
  assert.ok(html.includes(`"${expected}"`),
    `the page's refusal has drifted from validateShopKind's: ${expected}`);
});

// ---------------------------------------------------------------------------
// The collapsed search settings (2026-08-23). Focus, Lookback and Property SF
// moved behind a line that states their current values, so the form's only
// open question is the address. The trade is that the line IS the only thing
// on screen saying what the search will do — three controls the reader can
// see explain themselves, and a summary that has gone stale does not.
// ---------------------------------------------------------------------------

test("the collapsed settings line states what the search will actually do", () => {
  const words = html.match(/const TX_FOCUS_WORDS = \{[^}]*\};/);
  const fn = html.match(/function refreshSearchSettingsLine\(\) \{[\s\S]*?\n  \}/);
  assert.ok(words && fn, "could not bound refreshSearchSettingsLine — renamed or moved?");

  const line = { textContent: "" };
  const focus = { value: "both" };
  const size = { value: "" };
  let months = 24;
  const ctx = vm.createContext({
    searchSettingsLine: line,
    txFocusSel: focus,
    targetSizeInput: size,
    selectedLookbackMonths: () => months,
    // valuation.js's, copied rather than required: the browser reads it off
    // the VALUATION global, which this extraction has no way to destructure.
    numericValue: (str) => {
      if (str == null) return NaN;
      const m = String(str).replace(/,/g, "").match(/-?\d+(\.\d+)?/);
      return m ? parseFloat(m[0]) : NaN;
    },
  });
  new vm.Script(`${words[0]}\n${fn[0]}\n;this.refresh = refreshSearchSettingsLine;`,
    { filename: "index.html" }).runInContext(ctx);

  // The defaults, which is what nearly every visitor will read. Naming the
  // size default is the point: somebody who leaves the box empty should learn
  // it gets looked up, not wonder whether they have cost themselves the
  // number the hero multiplies.
  ctx.refresh();
  assert.equal(line.textContent, "Sales & leases · last 24 months · size from public records");

  focus.value = "leases";
  months = 6;
  ctx.refresh();
  assert.equal(line.textContent, "Leases only · last 6 months · size from public records");

  // A size that IS set replaces the promise to look one up.
  focus.value = "sales";
  months = 36;
  size.value = "24800";
  ctx.refresh();
  assert.equal(line.textContent, `Sales only · last 36 months · ${(24800).toLocaleString()} SF`);
  assert.match(line.textContent, / SF$/);

  // A half-typed custom window. Submit refuses this state, and while the
  // control is collapsed this line is the only thing that can say why — so it
  // must not quietly name a window that is not set.
  months = null;
  ctx.refresh();
  assert.match(line.textContent, /lookback not set/);
});

test("every seam that moves focus, window or size refreshes the settings line", () => {
  // The failure this guards is invisible on screen: the line keeps describing
  // the previous search while the controls it describes are collapsed. Only
  // the lookback has a funnel (setLookbackControls); focus and size are
  // assigned directly at the restore paths, so each of those needs the call.
  const seams = [
    // The user-facing controls.
    [/txFocusSel\.addEventListener\("change", refreshSearchSettingsLine\)/, "the focus select"],
    [/function setLookbackControls\(months\) \{[\s\S]*?refreshSearchSettingsLine\(\)/, "setLookbackControls"],
    // Machine writes that fire no "input" event of their own.
    [/function dropMachineSize\(\) \{[\s\S]*?refreshSearchSettingsLine\(\)/, "dropMachineSize"],
    [/noteMachineSize\(meta\.address, Math\.round\(found\)\);\s*\n\s*\/\/[\s\S]{0,220}?refreshSearchSettingsLine\(\)/,
      "the record-backed size autofill"],
    // Restores, which assign every one of the three without an event.
    // The restore seam. rerunHistory used to carry this call inline; it now
    // delegates to restoreFormFromMeta, which the two REOPEN paths call too —
    // they assign the same three values and never refreshed the line at all.
    [/function restoreFormFromMeta\(m\) \{[\s\S]*?refreshSearchSettingsLine\(\)/, "restoreFormFromMeta"],
    [/function rerunHistory\(m\) \{[\s\S]*?restoreFormFromMeta\(m\)[\s\S]*?requestSubmit\(\)/, "rerunHistory"],
    [/function syncSubjectFieldsToType\(\) \{[\s\S]*?refreshSearchSettingsLine\(\)/, "syncSubjectFieldsToType"],
  ];
  for (const [re, what] of seams) {
    assert.match(html, re, `${what} can move a settings value without refreshing the line`);
  }
  // The footprint estimate is the one machine write that needs no call of its
  // own: it dispatches "input" on #targetSize, and that listener refreshes.
  assert.match(html,
    /getElementById\("targetSize"\)\.addEventListener\("input", \(e\) => \{[\s\S]*?refreshSearchSettingsLine\(\)/,
    "the size input listener no longer refreshes the line, which also covers the footprint estimate");
});

test("the three controls are behind the settings summary, and keep their ids", () => {
  const open = html.indexOf('<details id="searchSettings"');
  const close = html.indexOf("</details>", open);
  assert.ok(open > 0 && close > open, "the search-settings disclosure is gone");
  const inside = html.slice(open, close);
  for (const id of ["txFocus", "lookback", "lookbackCustom", "targetSize", "lookbackHint", "targetSizeHint"]) {
    assert.ok(inside.includes(`id="${id}"`), `#${id} left the settings disclosure`);
  }
  // The summary has to carry the line and a word saying it can be opened: a
  // row of values with only a chevron reads as a status line, not a control.
  assert.match(inside, /<summary[\s\S]*?id="searchSettingsLine"[\s\S]*?rd-sum-act[\s\S]*?<\/summary>/);
});

test("the footprint estimate points at where the size actually is", () => {
  // It said "edit it under Details for comps", which had been wrong since the
  // size moved back onto the form (2026-08-16): it sent anyone correcting an
  // estimate to a drawer that does not contain the field.
  const note = html.match(/estNote\.textContent = `[^`]*`/);
  assert.ok(note, "could not find the footprint estimate's note");
  assert.ok(!/Details for comps/.test(note[0]),
    "the estimate note points at Details for comps, which has not held the size since 2026-08-16");
  assert.match(note[0], /change it below/);
});

// ---------------------------------------------------------------------------
// Two labels that credited the wrong thing (2026-08-23). Both were found by
// running the app and reading the screen, which is the only way this class
// shows up: each sentence is fine in isolation and wrong beside its neighbour.
// ---------------------------------------------------------------------------

test("the market-average card does not credit the comps it ignores", () => {
  // #compareMidSub sits under parsed.avg_price_per_sqft, which is deliberately
  // NOT recomputed when the reader excludes a comp. Measured on the sample:
  // excluding one moved the hero to $7,775,000-$8,500,000, the footer to
  // "MEDIAN OF 3 SALE COMPS - $110/SF" and the trust line to "1 excluded by
  // you", while this card held $113 under a label crediting those same comps.
  //
  // The markup default paints before renderComparison runs, so the two have to
  // agree or the honest label is preceded by a flash of the misleading one.
  const markup = html.match(/id="compareMidSub"[^>]*>([^<]*)</);
  assert.ok(markup, "could not find the #compareMidSub default");
  const call = html.match(/setCompareLabels\(\s*"Your Property vs\. Market",[\s\S]*?\n\s*\);/);
  assert.ok(call, "could not find the CRE comparison's setCompareLabels call");
  assert.ok(call[0].includes('"' + markup[1] + '"'),
    "#compareMidSub's default has drifted from the label renderComparison paints: " + markup[1]);

  // Scoped to the two sites that actually reach a screen rather than the whole
  // file: the comment at the call site quotes the old wording on purpose, and
  // a blanket search would forbid explaining the very bug being fixed.
  for (const [where, text] of [["the markup default", markup[1]], ["renderComparison", call[0]]]) {
    assert.ok(!/from pulled comps/.test(text),
      where + " credits the pulled comps for a figure that ignores the reader's exclusions");
  }

  // Whatever the wording becomes, it has to place the figure at the market
  // rather than at this reader's comp set — that is the whole correction.
  assert.match(markup[1], /market/i);

  // The Residential branch compares the ask against lastValuation, which DOES
  // track curation, so it must never inherit this caveat.
  const res = html.match(/function renderResidentialAskComparison\([\s\S]*?setCompareLabels\([\s\S]*?\);/);
  assert.ok(res, "could not bound the Residential comparison");
  assert.ok(!/not just these comps/.test(res[0]),
    "the Residential card compares against the live estimate; it has no stale-average caveat to make");
});

test("the analysis gate names a section that is actually on the form", () => {
  // It said "Property details", which the form has not been called since the
  // owner retitled it "Details for comps" on 2026-08-08 — so the one
  // instruction for unlocking the analysis tools named nothing on screen.
  const gate = html.match(/id="analysisEmpty"[^>]*>([^<]*)</);
  assert.ok(gate, "could not find the analysis gate copy");
  assert.ok(!/Property details/.test(gate[1]),
    "the analysis gate points at 'Property details', a section name the form does not use");
  const named = gate[1].match(/Enter an NOI in (.+?) above/);
  assert.ok(named, "the analysis gate no longer names where the NOI field is: " + gate[1]);
  // Pinned against the summary the form actually renders, so a future retitle
  // fails the build here rather than stranding this sentence again.
  assert.ok(html.includes("+ " + named[1] + " <span"),
    'the analysis gate sends the reader to "' + named[1] + '", which is not the form\'s own summary label');
});

// The sample report is the one CompNinja a prospect reads before signing up,
// so its illustrative data has to survive the product's own honesty checks.
test("the sample report's stated search radius covers its own comps", () => {
  const V = require("../valuation.js");
  const i = html.indexOf("const SAMPLE_REPORT");
  assert.ok(i > 0, "could not find SAMPLE_REPORT");
  const src = html.slice(i, html.indexOf("\n  };", i) + 5);
  const ctx = vm.createContext({});
  new vm.Script(src + "\n;this.S = SAMPLE_REPORT;", { filename: "index.html" }).runInContext(ctx);
  const S = ctx.S;

  const R = 3958.8, rad = (d) => (d * Math.PI) / 180;
  const miles = (a, b, c, d) => {
    const dLat = rad(c - a), dLon = rad(d - b);
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  };
  const sLat = Number(S.subject_lat), sLng = Number(S.subject_lng);
  const dists = S.comps
    .filter((c) => isFinite(Number(c.lat)) && isFinite(Number(c.lng)))
    .map((c) => miles(sLat, sLng, Number(c.lat), Number(c.lng)));
  assert.ok(dists.length >= 3, "the sample's comps lost their coordinates");
  const farthest = Math.max(...dists);

  const claimed = V.parseRadiusMiles(S.search_radius);
  assert.ok(claimed != null, `the sample's search_radius states no distance: ${S.search_radius}`);

  // The claim said "~5 miles" against comps 8-17 miles out until 2026-08-23.
  // Nothing wrong reached the screen — reconcileRadiusClaim suppressed the
  // line once the real distances arrived (that is what #166 shipped) — but
  // the demo therefore showed no search radius at all, and the fixture was
  // relying on the product papering over it on every render.
  assert.ok(!V.radiusClaimContradicted(S.search_radius, farthest),
    `the sample claims ${claimed} mi but its own comps reach ${farthest.toFixed(1)} mi, so the report suppresses the line`);

  // Stricter than radiusClaimContradicted on purpose: that function allows a
  // 25% slack because a real search's radius is approximate. This fixture is
  // written by us, so it should cover its comps outright rather than survive
  // on the tolerance — otherwise a later comp edit silently spends the slack.
  assert.ok(claimed >= farthest,
    `the sample's radius (${claimed} mi) only clears its farthest comp (${farthest.toFixed(1)} mi) on slack`);
});

// ---------------------------------------------------------------------------
// Typing an NOI on the sample must not cost it its building
//
// The subject-edit listener rebuilds meta.subject wholesale from the form,
// which is right for every report the form describes. The sample is the one
// it does not: its 74,000 SF and $8.14M asking price go straight to
// renderResults and are never written into #targetSize / #targetPrice. So the
// rebuild read two empty boxes, and typing 520000 into the NOI box (what the
// sample's own "Enter an NOI in Details for comps" line asks for) moved the
// hero from $8,025,000 / $8,325,000 / $8,625,000 "at $112/SF, comp median" to
// $8,250,000 / $8,600,000 / $8,975,000 "income approach midpoint", and took
// the asking-price comparison with it.
//
// These run the real listener, the real #sampleBtn handler and the real
// targetRange / subjectRangeFromMeta against stand-in inputs. The last of
// those is the call renderOwnerHero makes to decide whether it has a size to
// multiply, so "it still returns 74,000" is "the hero stays comp-based".
// ---------------------------------------------------------------------------

function sampleEditHarness() {
  const cut = (from, to, what) => {
    const i = html.indexOf(from);
    assert.ok(i > 0, `could not find ${what} — renamed or moved?`);
    const j = html.indexOf(to, i);
    assert.ok(j > i, `could not bound ${what}`);
    return html.slice(i, j + to.length);
  };
  const subjectConst = html.match(/const SAMPLE_SUBJECT = \{[^}]*\};/);
  assert.ok(subjectConst, "could not find SAMPLE_SUBJECT");
  const src = [
    "let currentMeta = null, currentParsed = null, subjectEditTimer = null;",
    "const SAMPLE_REPORT = { comps: [] };",
    // What renderResults does to the two the listener reads, and nothing else.
    "function renderResults(parsed, meta) { currentParsed = parsed; currentMeta = meta; }",
    cut("  function targetRange(minId, maxId) {", "\n  }\n", "targetRange"),
    cut("  function subjectRangeFromMeta(kind) {", "\n  }\n", "subjectRangeFromMeta"),
    // The listener, in the file's own order: SAMPLE_SUBJECT is declared some
    // twelve thousand lines BELOW subjectFromForm, which only reads it once a
    // sample is on screen. Assembled the other way round, this would pass
    // even if that read ever moved somewhere it runs at load.
    cut("  const sampleTyped = new Set();", "\n  });\n", "the subject-edit listener"),
    subjectConst[0],
    cut('  document.getElementById("sampleBtn").addEventListener("click", () => {', "\n  });\n", "the sample button's handler"),
    "return {",
    "  show: renderResults,",
    "  subject: () => currentMeta.subject,",
    "  sizeForHero: () => subjectRangeFromMeta('size'),",
    "  priceForCard: () => subjectRangeFromMeta('price'),",
    "  sampleSubject: () => SAMPLE_SUBJECT,",
    "};",
  ].join("\n");

  const fields = {};
  const doc = {
    getElementById: (id) => (fields[id] = fields[id] || {
      value: "",
      on: {},
      addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); },
    }),
  };
  // The 300ms debounce, run by hand.
  let pending = null;
  const seen = { hero: [], saved: 0 };
  const noop = () => {};
  const V = require("../valuation.js");
  const api = new Function("document", "numericValue", "readSubjectDetails",
    "renderOwnerHero", "renderAnalysisCluster", "renderComparison", "renderMarketChart",
    "renderTableBody", "saveHistory", "hideLoadingCard", "showStatus", "setTimeout", "clearTimeout",
    src)(doc, V.numericValue, () => ({}),
    (parsed, meta) => { seen.hero.push({ ...meta.subject }); }, noop, noop, noop,
    noop, () => { seen.saved++; }, noop, noop,
    (fn) => { pending = fn; return 1; }, () => { pending = null; });

  const input = (id, value, isTrusted) => {
    doc.getElementById(id).value = value;
    for (const fn of doc.getElementById(id).on.input) fn({ isTrusted });
    assert.ok(pending, `an input on #${id} did not schedule the re-render`);
    const run = pending;
    pending = null;
    run();
    return api.subject();
  };
  return {
    ...api,
    fields,
    seen,
    field: (id) => doc.getElementById(id),
    openSample: () => { for (const fn of doc.getElementById("sampleBtn").on.click) fn(); },
    // A visitor's keystrokes, and a script's dispatchEvent(new Event("input")).
    type: (id, value) => input(id, value, true),
    machine: (id, value) => input(id, value, false),
  };
}

test("typing an NOI on the sample keeps its size and asking price", () => {
  const h = sampleEditHarness();
  h.openSample();
  assert.equal(h.subject().sizeMin, 74000, "the sample no longer opens with its 74,000 SF");

  const s = h.type("noi", "520000");
  assert.equal(s.noi, 520000, "the NOI the visitor typed has to arrive, or the analysis stays locked");
  assert.equal(s.sizeMin, 74000,
    "typing an NOI dropped the sample's size, so the hero falls from the comp range to the income approach");
  assert.equal(s.sizeMax, 74000);
  assert.equal(s.priceMin, 8140000, "typing an NOI dropped the sample's asking price");
  assert.equal(s.priceMax, 8140000);

  // What renderOwnerHero asks before it multiplies, and what it was handed.
  assert.deepEqual(h.sizeForHero(), { min: 74000, max: 74000 });
  assert.deepEqual(h.priceForCard(), { min: 8140000, max: 8140000 });
  assert.equal(h.seen.hero.at(-1).sizeMin, 74000, "the hero was re-rendered without the size");

  // The cap rate beside it behaves the same way.
  const c = h.type("capRate", "6.25");
  assert.equal(c.capRate, 6.25);
  assert.equal(c.sizeMin, 74000);
  assert.equal(c.priceMin, 8140000);

  assert.equal(h.seen.saved, 0, "an edit on the sample was saved to history");
});

test("the sample is never written into the search form", () => {
  // The other way to fix the test above is to fill #targetSize and
  // #targetPrice when the sample opens, as the restore paths do. Those restore
  // an address with them. The sample would leave 74,000 SF and $8.14M under
  // whatever address is typed next, and the submit handler reads both: the
  // size rides /api/comps and multiplies the next report's $/SF.
  const h = sampleEditHarness();
  h.openSample();
  h.type("noi", "520000");
  assert.equal(h.field("targetSize").value, "", "the sample's size was written into the form");
  assert.equal(h.field("targetPrice").value, "", "the sample's asking price was written into the form");

  // And nothing was handed the constant to write on: a second look at the
  // sample has to open with the same figures as the first.
  assert.notEqual(h.subject(), h.sampleSubject());
  assert.deepEqual({ ...h.sampleSubject() },
    { sizeMin: 74000, sizeMax: 74000, priceMin: 8140000, priceMax: 8140000, noi: null });
});

test("a size left in the form by an earlier search does not become the sample's", () => {
  // renderOwnerHero auto-fills #targetSize on every real report, so after one
  // search the box is never empty. "Keep the sample's size when the box is
  // blank" would fix a cold page load and still swap in the last building's
  // square footage here, the moment an NOI is typed.
  const h = sampleEditHarness();
  h.field("targetSize").value = "152400";
  h.field("targetPrice").value = "21000000";
  h.openSample();
  const s = h.type("noi", "520000");
  assert.equal(s.sizeMin, 74000, "the previous search's size replaced the sample's");
  assert.equal(s.priceMin, 8140000, "the previous search's asking price replaced the sample's");
});

test("a size or price the visitor types on the sample does apply, and emptying it gives the sample's back", () => {
  const h = sampleEditHarness();
  h.openSample();

  let s = h.type("targetSize", "100000");
  assert.equal(s.sizeMin, 100000, "editing the size on the sample must still revalue it");
  assert.equal(s.priceMin, 8140000, "a size edit took the asking price nobody touched");

  s = h.type("targetPrice", "9000000");
  assert.equal(s.priceMin, 9000000);
  assert.equal(s.sizeMin, 100000, "a later edit forgot the size typed a moment ago");

  // The sample has no looked-up size to fall back to, so a blank box that
  // meant "no size" would strand it on the income approach again.
  s = h.type("targetSize", "");
  assert.equal(s.sizeMin, 74000);
  assert.equal(s.priceMin, 9000000);
});

test("an input event nobody typed does not resize the sample", () => {
  // Two scripts dispatch "input" on #targetSize: the per-type detail fields
  // (to trigger this very re-render) and the footprint estimate, which fills
  // the box for the NEXT address while its confirm dialog is open.
  const h = sampleEditHarness();
  h.openSample();
  const s = h.machine("targetSize", "9900");
  assert.equal(s.sizeMin, 74000, "a machine-written size was taken as the visitor's edit of the sample");
});

test("a size box the visitor emptied is not theirs any more when a script fills it", () => {
  // Type a size on the sample, delete it, then start a search for another
  // address: the confirm dialog's footprint estimate fills the empty box and
  // dispatches "input". The box was typed in once, and if that were still
  // remembered the sample behind the dialog would take the next building's
  // size, and keep it when the dialog is cancelled.
  const h = sampleEditHarness();
  h.openSample();
  assert.equal(h.type("targetSize", "100000").sizeMin, 100000);
  assert.equal(h.type("targetSize", "").sizeMin, 74000);
  assert.equal(h.machine("targetSize", "9900").sizeMin, 74000,
    "a machine-written size was taken as the visitor's because they had typed in that box earlier");
  // Typing in it again makes it theirs again.
  assert.equal(h.type("targetSize", "88000").sizeMin, 88000);
});

test("opening the sample again starts from its own figures", () => {
  const h = sampleEditHarness();
  h.openSample();
  assert.equal(h.type("targetSize", "100000").sizeMin, 100000);
  // The 100,000 is still in the box. It was typed over the last look.
  h.openSample();
  assert.equal(h.subject().sizeMin, 74000);
  assert.equal(h.type("noi", "520000").sizeMin, 74000,
    "a size typed on an earlier look at the sample came back on the next keystroke");
});

test("a real report still takes its subject from the form, whole", () => {
  // The sample's rule must not leak: on every other report the form IS the
  // subject, a blank size means "none typed" (the hero then falls back to the
  // looked-up one), and the edit is saved.
  const h = sampleEditHarness();
  // Even straight after a sample whose size box was typed in.
  h.openSample();
  h.type("targetSize", "100000");
  h.field("targetSize").value = "";

  h.show({ comps: [] }, { address: "12 Oak St, Boise, ID", type: "Industrial", subject: { sizeMin: 24800 } });
  let s = h.type("noi", "210000");
  assert.equal(s.sizeMin, null, "a real report kept a size its form no longer holds");
  assert.equal(s.priceMin, null);
  assert.equal(s.noi, 210000);
  assert.equal(h.seen.saved, 1, "an edit on a real report must still be saved");

  // Machine-written or typed, a real report's form size counts either way:
  // that is how the footprint estimate and the detail fields reach it.
  s = h.machine("targetSize", "24800");
  assert.equal(s.sizeMin, 24800);
});

// ---------------------------------------------------------------------------
// "Continue with Google" (2026-08-25). The button is a plain anchor into
// GET /auth/google, shipped hidden and revealed only by /api/config's
// googleAuth flag — the Buy-button rule, because most deployments (and every
// local dev run) have no OAuth client and the anchor would 404. These pin the
// three pieces that have to agree: the markup ships dark, the reveal reads
// the config flag, and the callback's failure exit (?gerr=1) has a message
// waiting for it.
test("the Google button ships hidden and is revealed only by config", () => {
  assert.match(html, /<div id="acctGoogleRow" class="hidden">/,
    "the button must ship hidden — a control that can only fail never renders");
  assert.match(html, /id="acctGoogle" href="\/auth\/google"/,
    "the button is an anchor into the server's OAuth door, not a JS submit");
  assert.match(html, /googleAuthLive = Boolean\(cfg\.googleAuth\)/,
    "the reveal must read /api/config's flag, never assume");
  assert.match(html, /acctMode === "signin" \|\| acctMode === "signup"/,
    "the button belongs to the two sign-in tabs, not the reset/forgot forms");
  assert.match(html, /get\("gerr"\)/,
    "the callback's failure exit (?auth=signin&gerr=1) needs its message");
});

// ---------------------------------------------------------------------------
// Cancelling the /?auth=signin door returns a signed-out visitor to the
// landing page, instead of stranding them on the app
// ---------------------------------------------------------------------------
//
// Owner-reported 2026-08-29, alongside the Pricing half of the same defect.
// The account modal lives only in this file, so /?auth=signin is a full
// navigation off whatever page the visitor was reading. Nothing then pointed
// back: closeAcctModal only added `hidden`, and the visitor was left on the
// app behind the wall's lock card having never asked to see it.
//
// No DOM here, so these assert the shape in the source -- the same trade the
// pricing one-shot tests below make, and for the same reason: cheap, and they
// fail the moment somebody unpicks a guard.

test("the signin door arms the landing-page exit, and signup never does", () => {
  assert.match(html, /exitToLandingOnCancel = authParam === "signin";/,
    "the door must arm the exit for signin only");
  // The asymmetry is load-bearing, not an oversight. A signup arrival carries
  // the address typed into the landing page's own form (pendingLandingAddress
  // .v1), which is waiting in the search field by the time they cancel;
  // bouncing them back would throw it away and undo that funnel.
  assert.ok(!/exitToLandingOnCancel = true;/.test(html),
    "nothing may arm the exit unconditionally -- signup would inherit it");
  // Inside the !currentUser guard, so a member following a stale link from a
  // cached page never arms it at all.
  const door = html.match(
    /if \(!currentUser && \(authParam === "signup" \|\| authParam === "signin"\)\) \{[\s\S]{0,400}?exitToLandingOnCancel/);
  assert.ok(door, "the exit is armed outside the signed-out door block");
});

test("the landing-page exit is one-shot and never fires on a successful sign-in", () => {
  const fn = html.match(/function closeAcctModal\(\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, "closeAcctModal moved or changed shape");
  const body = fn[0];
  // Captured and cleared before anything else, like every pending flag beside
  // it: reopening the modal from the lock card, or signing out and back in on
  // this same page load, must not inherit an answered door arrival.
  assert.match(body, /const exitToLanding = exitToLandingOnCancel;\s*\n\s*exitToLandingOnCancel = false;/,
    "the exit flag must be captured and cleared at the top of the close");
  // currentUser, because both successful-auth paths close this modal too (one
  // of them twice, through the import prompt) and a member must land on the
  // app -- that is what they signed in FOR. accountWall, because with the wall
  // off `/` serves this very file and the navigation is a pointless reload.
  assert.match(body, /if \(exitToLanding && !currentUser && accountWall\) location\.href = "\/";/,
    "the exit must be guarded on both the visitor and the wall");
});

// ---------------------------------------------------------------------------
// The pricing deep link is a one-shot, so it may never act on a GUESS
// ---------------------------------------------------------------------------
//
// Reported 2026-08-29: clicking Pricing in any server-rendered header landed
// on a bare home page with no modal, and only a SECOND click opened it.
//
// refreshBillingUI() runs during bootstrap as well (refreshAccountUI calls
// it), before /api/config has answered. At that point proConfig is still the
// boot-time `{ enabled: false }` default, so billingLive() reads FALSE on a
// deployment whose billing is perfectly live. The consumption block flipped
// the one-shot on that early call, skipped the modal, and cleared ?pricing=1
// from the URL anyway -- leaving nothing for the later call that had the real
// answer.
//
// This is the identical mistake applyExplorerGating() already guards against,
// and `proConfigResolved` is the flag written for it. There is no DOM here to
// drive the race, so these assert the guard is present in the source: cheap,
// and they fail the moment someone removes it.

test("the pricing deep link waits for a real config answer before consuming", () => {
  assert.match(html, /if \(pendingPricingHash && proConfigResolved\) \{/,
    "the ?pricing=1 one-shot must be gated on proConfigResolved, not consumed " +
    "on the boot-time proConfig default");
});

test("the pricing one-shot is not cleared on the same pass that skips the modal", () => {
  // The guard has to sit on the OUTER `if`. Folding it into the `live && !pro`
  // test would still flip pendingPricingHash and still rewrite the URL, which
  // is the whole bug -- the modal is not the only thing being lost.
  const block = html.match(
    /if \(pendingPricingHash && proConfigResolved\) \{[\s\S]{0,700}?\n    \}/);
  assert.ok(block, "the pricing consumption block moved or changed shape");
  assert.ok(/pendingPricingHash = false;/.test(block[0]),
    "the one-shot is still cleared inside the guarded block");
  assert.ok(/history\.replaceState/.test(block[0]),
    "the URL cleanup is still inside the guarded block, not outside it");
});

test("proConfigResolved is only ever set from a real /api/config answer", () => {
  // Two call sites (initGate and refreshProConfig), both immediately after the
  // assignment from cfg. If a third appears that guesses, both deep links --
  // pricing and ?explore= -- silently regain the bug above.
  const sets = html.match(/proConfigResolved = true/g) || [];
  assert.equal(sets.length, 2,
    "expected exactly the two config-answer call sites to set proConfigResolved");
  assert.match(html, /let proConfigResolved = false;/,
    "the flag must default to false, so nothing acts before config lands");
});

// ---------------------------------------------------------------------------
// The Date column must sort into an order that exists
//
// The comparator compared parseable pairs chronologically and everything else
// lexicographically, which is not a total order: "Sep 2025" > "Q3 2025" and
// "Q3 2025" > "Feb 2026" by string, while "Sep 2025" < "Feb 2026" by date.
// Array.sort given a contradictory comparator returns an arbitrary permutation,
// and this one put Feb 2026 first in an ASCENDING sort. comp.date is
// unconstrained model text and "Active" and "Q3 2025" are both real stored
// values, so it fired on ordinary reports.
//
// Compiled out of the page rather than restated here, so the test is exercising
// the shipped comparator and not a copy of it.
// ---------------------------------------------------------------------------

function dateComparator() {
  const start = html.indexOf("currentComps.sort((a, b) => {");
  assert.ok(start >= 0, "the comp sort should still exist");
  const from = html.indexOf("      if (col.isDate) {", start);
  const to = html.indexOf("      if (col.numeric) {", from);
  assert.ok(from > 0 && to > from, "could not bound the isDate branch");
  // The string tail is the branch this used to fall through to; keeping it
  // means the test would still see the old intransitivity if it came back.
  return new Function("av", "bv", "dir",
    "const col = { isDate: true }, sortState = { dir: dir };" +
    html.slice(from, to) +
    'return String(av || "").toLowerCase()' +
    '.localeCompare(String(bv || "").toLowerCase()) * dir;');
}

test("the Date comparator is a total order, whatever the model wrote", () => {
  const cmp = dateComparator();
  const A = "Sep 2025", B = "Feb 2026", Z = "Q3 2025";

  // The contradiction itself: if all three of these held, no order exists.
  const cyclical = cmp(A, Z, 1) > 0 && cmp(Z, B, 1) > 0 && cmp(A, B, 1) < 0;
  assert.equal(cyclical, false, "A > Z > B while A < B is a comparator with no valid answer");

  const asc = (rows) => [...rows].sort((x, y) => cmp(x, y, 1));
  assert.deepEqual(asc([B, Z, A]), asc([A, Z, B]),
    "the same three comps must sort the same however they arrived");
  assert.equal(asc([B, Z, A])[0], A, "ascending starts at the oldest real date");
});

test("an unreadable date sinks in both directions, like an unreadable number", () => {
  const cmp = dateComparator();
  const rows = ["Feb 2026", "Active", "Jan 2025"];
  const asc = [...rows].sort((x, y) => cmp(x, y, 1));
  const desc = [...rows].sort((x, y) => cmp(x, y, -1));
  assert.deepEqual(asc, ["Jan 2025", "Feb 2026", "Active"]);
  assert.deepEqual(desc, ["Feb 2026", "Jan 2025", "Active"]);
  assert.equal(asc.at(-1), "Active", "never sorted among the real dates");
  assert.equal(desc.at(-1), "Active", "and not floated to the top by reversing");
});

// ---------------------------------------------------------------------------
// Reopening a saved report must not value it with the last search's building
//
// subjectRangeFromMeta / askingRangeFrom / subjectCapRate fall back to the live
// form inputs when the report's own meta carries no figure — and the comment on
// the first of them says a reopened report "has no form inputs to read". True
// on a cold load, false after any search: renderOwnerHero auto-fills
// #targetSize with the size it looked up. So reopening a saved house after
// searching a 152,400 SF warehouse multiplied the house's $/SF by the
// warehouse's square footage. CLAUDE.md calls the subject size the most
// expensive number in the report; this is it arriving from another building.
// ---------------------------------------------------------------------------

function restoreFormFn() {
  const from = html.indexOf("  function restoreFormFromMeta(m) {");
  assert.ok(from > 0, "restoreFormFromMeta should still exist");
  const to = html.indexOf("\n  }\n", from) + 4;
  const fields = {};
  const doc = {
    getElementById: (id) => (fields[id] = fields[id] || { value: "" }),
  };
  const fn = new Function("document", "syncSubjectFieldsToType", "renderTypeStatus",
    "setLookbackControls", "writeSubjectDetails", "refreshSearchSettingsLine", "__fields",
    "let typeResolution = null;" + html.slice(from, to) +
    "return (m) => { restoreFormFromMeta(m); return __fields; };");
  const noop = () => {};
  let wroteDetails = "unset";
  return {
    fields,
    run: fn(doc, noop, noop, noop, (d) => { wroteDetails = d; }, noop, fields),
    details: () => wroteDetails,
  };
}

test("reopening a report blanks a field the new report has no figure for", () => {
  const h = restoreFormFn();
  // The previous search left the warehouse's looked-up size in the form.
  h.fields.targetSize = { value: "152400" };
  h.fields.targetPrice = { value: "8200000" };
  h.fields.capRate = { value: "6.25" };
  h.fields.noi = { value: "410000" };

  // A saved house whose owner never typed any of them.
  h.run({ address: "12 Oak St, Boise, ID", type: "Residential", subject: {} });

  assert.equal(h.fields.targetSize.value, "",
    "a blank size must be written as blank — this is the number the hero multiplies");
  assert.equal(h.fields.targetPrice.value, "");
  assert.equal(h.fields.capRate.value, "");
  assert.equal(h.fields.noi.value, "");
  assert.equal(h.fields.address.value, "12 Oak St, Boise, ID");
});

test("a report that does carry its own figures still restores them", () => {
  const h = restoreFormFn();
  h.fields.targetSize = { value: "152400" };
  h.run({
    address: "12 Oak St, Boise, ID", type: "Residential",
    subject: { sizeMin: 2100, priceMin: 615000, capRate: 5.5, noi: 33000 },
  });
  assert.equal(h.fields.targetSize.value, 2100);
  assert.equal(h.fields.targetPrice.value, 615000);
  assert.equal(h.fields.capRate.value, 5.5);
  assert.equal(h.fields.noi.value, 33000);
});

test("both reopen paths restore the form before they render", () => {
  for (const fn of ["openHistoryReport", "openPortfolioItem"]) {
    const from = html.indexOf("function " + fn + "(");
    assert.ok(from > 0, fn + " should still exist");
    // Comment lines are stripped first: the code comments at both call sites
    // name renderResults while explaining the ordering, and an index into a
    // sentence about the rule is not an index into the rule.
    const body = html.slice(from, html.indexOf("\n  }\n", from))
      .split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    const restore = body.indexOf("restoreFormFromMeta(");
    const render = body.indexOf("renderResults(");
    assert.ok(restore > 0, fn + " must restore the form from the report's meta");
    assert.ok(render > 0, fn + " should still render");
    assert.ok(restore < render,
      fn + " must restore BEFORE rendering, or the hero reads the previous search's inputs");
  }
});

// ---------------------------------------------------------------------------
// "FL 33101" is a state and a ZIP, not floor 33101
//
// unitDesignatorOf gates three things: the OSM footprint size estimate, the
// Street View / aerial photo on every map pin, and the verified_key that
// migration 035's portfolio dedupe runs on. "fl" is in the keyword vocabulary
// and FL is a state abbreviation, so every Florida address matched — no size
// estimate, no pin photo, and one building typed three ways saved as three
// properties, for the whole state, with nothing anywhere reporting it.
//
// A refusal is invisible by design (the comment on the vocabulary says a false
// positive "silently costs a size estimate and a photo"), which is exactly why
// the must-PASS direction needs a test and not only the must-REFUSE one.
// ---------------------------------------------------------------------------

function unitDesignatorFn() {
  const from = html.indexOf("var UNIT_KEYWORDS =");
  const to = html.indexOf("const typeGuessCache");
  assert.ok(from > 0 && to > from, "could not bound the unit-designator block");
  return new Function(html.slice(from, to) + "; return unitDesignatorOf;")();
}

test("an ordinary address in Florida is not read as one unit of a site", () => {
  const unitOf = unitDesignatorFn();
  for (const address of [
    "873 E Citation Ct, Miami, FL 33101",
    "1450 NW 20th St, Fort Lauderdale, FL 33311",
    "900 Building Materials Way, Tampa, FL 33602",
    "12 Lotus Dr, Miami, FL 33101",
    "77 Bay St, Miami, FL 33101-4021",
  ]) {
    assert.equal(unitOf(address), null,
      address + " must keep its photo, its footprint size and its portfolio key");
  }
});

test("stripping the state and ZIP does not cost a real unit designator", () => {
  const unitOf = unitDesignatorFn();
  const units = [
    ["6728 W Fairview Ave Trailer 51, Boise, ID", "trailer 51"],
    ["123 Main St Apt 3B, Boise, ID 83702", "apt 3b"],
    ["500 Oak Ave Ste 200, Dallas, TX 75201", "ste 200"],
    ["77 Bay St #45, Miami, FL 33101", "#45"],
    // A genuine floor in Florida: the tail goes, the designator stays.
    ["500 Main St Fl 3, Miami, FL 33101", "fl 3"],
  ];
  for (const [address, want] of units) {
    assert.equal(String(unitOf(address)).toLowerCase(), want, address);
  }
  // The street names the vocabulary's own comment says it must not eat.
  for (const address of ["100 Roomy Lane, Boise, ID", "3 Ste Genevieve Ave, St Louis, MO 63101",
    "200 United Nations Plaza, New York, NY 10017", "500 Lot Ave, Dallas, TX 75201"]) {
    assert.equal(unitOf(address), null, address);
  }
});

// ---------------------------------------------------------------------------
// A portfolio holds what you OWN (2026-08-31)
//
// Every signed-in search used to auto-save itself into the portfolio, which
// made "Your properties" a log of everything the account had ever looked up.
// saveHistory() now writes to /api/recents instead, and the ONLY portfolio
// write left on that path is the pending "Refresh valuation" branch — which is
// not an exception: the member already claimed that property, and clicking
// Refresh on it is the ask.
//
// Source-scanned rather than executed, because the failure is a single line
// coming back in a 20,000-line file and it would look entirely reasonable in a
// diff. The route-level half of this rule lives in test/recents-run.test.js.
// ---------------------------------------------------------------------------
test("a search files itself under recents, never onto the desk", () => {
  const body = html.match(/function saveHistory\(meta, data\)[\s\S]*?\n  \}\n/);
  assert.ok(body, "saveHistory must still exist");
  const src = body[0];

  assert.match(src, /acctApi\("POST", "\/api\/recents"/,
    "a completed search has to be recorded somewhere the member can reach it");

  // The one surviving portfolio write, and the guard that keeps it honest.
  const portfolioWrites = src.match(/acctApi\("POST", "\/api\/portfolio"/g) || [];
  assert.equal(portfolioWrites.length, 1,
    "exactly one portfolio write may remain in saveHistory: the Refresh branch");
  assert.match(src, /pendingPortfolioRefresh &&\s*\n\s*pendingPortfolioRefresh\.address === meta\.address/,
    "and it must stay gated on the member having asked to refresh THAT property");
  assert.match(src, /id: refreshId/,
    "the Refresh branch updates an existing item by id; it never creates one");
});

test("the signup import lands in recents, not on a new member's desk", () => {
  // The worst instance of the old behaviour: whatever reports the browser
  // happened to be holding became a portfolio, before anybody had seen the
  // product or claimed anything.
  const handler = html.match(/acctImportYes"\)\.addEventListener\("click"[\s\S]*?\n  \}\);/);
  assert.ok(handler, "the import handler must still exist");
  assert.match(handler[0], /acctApi\("POST", "\/api\/recents"/);
  assert.doesNotMatch(handler[0], /\/api\/portfolio/,
    "importing browser history must never fill a desk");
});

test("clearing recent searches clears the server copy too", () => {
  // Otherwise "clear" empties this browser, leaves the list standing on the
  // member's other devices, and repopulates itself here on the next fetch.
  const handler = html.match(/clearHistoryBtn"\)\.addEventListener\("click"[\s\S]*?\n  \}\);/);
  assert.ok(handler, "the clear handler must still exist");
  assert.match(handler[0], /acctApi\("DELETE", "\/api\/recents"\)/);
});

// --- The code box, in Settings ----------------------------------------------
//
// VAULT_PASSKEY (and TESTER_PASSKEY, which shares the input; it was off from
// 2026-10-17 to 2026-11-10) is redeemed from ONE box, and on 2026-08-31 that box
// moved out of the pricing modal's "Have a code?" disclosure into the
// Settings panel — the codes went to friends, family and testers, so the
// place to type one is the panel you open to look at your own account. These pin the move, because the two ways to undo it are
// both invisible on screen: a second copy put back in the modal (two inputs,
// two message elements, two visibility rules, and whichever one a person finds
// first), and a handler left pointing at an element that no longer exists —
// index.html's script aborts WHOLE on a throw, so a stale
// getElementById(...).addEventListener takes the entire front end down while
// the page still renders its HTML and CSS.

// The one big inline block — the whole front end. Picked as the longest real
// JS block rather than by index, so a new small inline script above it (an
// analytics shim, a boot guard) cannot silently point these at the wrong one.
function appScript() {
  const real = extractScriptBlocks(html).filter(isRealJsBlock);
  assert.ok(real.length > 0, "no real inline script blocks found");
  return real.reduce((a, b) => (b.body.length > a.body.length ? b : a)).body;
}

test("the code box lives in the Settings panel, and only there", () => {
  const inputs = html.split('id="passkeyInput"').length - 1;
  assert.equal(inputs, 1,
    "exactly one code input — a second copy is a second thing to keep in step");

  const settings = html.indexOf('id="settingsModal"');
  const close = html.indexOf('id="settingsClose"');
  const row = html.indexOf('id="passkeyRow"');
  assert.ok(settings > 0 && close > settings, "settings modal brackets not found");
  assert.ok(row > settings && row < close,
    "#passkeyRow must sit inside the settings modal, between #settingsModal and #settingsClose");

  // The pricing modal is earlier in the document and must carry no copy.
  const pricing = html.indexOf('id="pricingModal"');
  assert.ok(pricing > 0 && pricing < settings, "pricing modal is expected before the settings modal");
  const pricingMarkup = html.slice(pricing, settings);
  assert.ok(!/id="passkey/.test(pricingMarkup),
    "the pricing modal must not carry a second code box");
});

test("nothing still reaches for the disclosure the settings row replaced", () => {
  // The row shows its input directly, so #passkeyToggle and #passkeyForm are
  // gone. A handler outliving its element throws on load and kills the app.
  for (const dead of ["passkeyToggle", "passkeyForm"]) {
    assert.ok(!html.includes(dead),
      dead + " is gone from the markup, so no script may still name it");
  }
});

test("every element the code box's handlers address exists in the markup", () => {
  const script = appScript();
  for (const id of ["passkeyRow", "passkeyInput", "passkeySubmit", "passkeyMsg"]) {
    assert.ok(script.includes('"' + id + '"'), id + " must still be wired up");
    assert.ok(html.includes('id="' + id + '"'), id + " must exist in the markup");
  }
});

test("redeeming from Settings reports the outcome instead of closing a modal", () => {
  const script = appScript();
  const start = script.indexOf("async function submitPasskey");
  assert.ok(start > 0, "submitPasskey not found");
  const body = script.slice(start, start + 3000);
  assert.ok(!body.includes("closePricingModal()"),
    "the box is in Settings now; closing the pricing modal would hide the Plan row that just repainted");
  assert.ok(body.includes("refreshProConfig()"),
    "a grant must re-read /api/config so the Plan row above it updates in place");
  // The route answers a re-redemption with a 200 and `already`. Reported as
  // an error it would read as a code that stopped working.
  assert.ok(body.includes("data.already"),
    "an already-redeemed code must read as success, not failure");
});

// --- The feedback badge -----------------------------------------------------
//
// The ninja is where members leave recommendations, ideas and problems. It
// was the beta channel, gated on the TESTER grant, until 2026-10-17; now every
// signed-in member gets it and nobody signed out does. Three ways to break it
// are invisible on screen, so each gets a test: it could ship gated on a plan
// again (or shown to strangers), its hidden state could lose the cascade to
// .tninja's own display rule, and its modal could be left out of the Escape
// lists — where the cost is not a stuck modal but the REPORT underneath being
// closed and the typed feedback lost.

test("the badge is injected from one source, never hand-copied into this file", () => {
  // The markup, its CSS and its handlers live in server.js's TESTER_BADGE_*
  // constants, because /vault and /bulk emit the SAME block through
  // marketShell. A copy here would be the drift test/nav-parity.test.js
  // exists for: two ninjas, one of which quietly stops matching the other.
  assert.equal(html.split("<!--TESTER_BADGE-->").length - 1, 1,
    "exactly one marker, which server.js replaces at serve time");
  assert.ok(!html.includes('id="testerBadge"'),
    "the badge markup must come from server.js, not from a copy in this file");
  assert.ok(!html.includes(".tninja{"),
    "the badge CSS moved to server.js with the markup it styles");
  assert.ok(!html.includes("function sendTesterFeedback"),
    "the submit handler ships with the injected markup, so /vault behaves identically");
});

test("this file still owns the reveal, and cannot throw if the injection is missing", () => {
  const script = appScript();
  // From the declaration THROUGH the toggle — stopping at the first semicolon
  // lands on the getElementById line and proves nothing about what gates it.
  const reveal = script.match(/const testerBadgeEl[\s\S]{0,260}?toggle\([^;]*;/);
  assert.ok(reveal, "the reveal is gone — nothing would ever show the badge in the app");
  // Every signed-in member since 2026-10-17 (testers only before): the badge
  // is where members leave recommendations, so it rides the session alone.
  assert.match(reveal[0], /toggle\("hidden", !currentUser\)/,
    "reveal for every signed-in member");
  assert.doesNotMatch(reveal[0], /isTesterPro|pro\b|isPro/,
    "never gated on a plan: a trial, a free account and Pro all get it");

  // Everything that reaches for the injected ids must tolerate their absence:
  // this file's script aborts WHOLE on a throw, so a failed injection would
  // take the entire front end down rather than merely lose a badge.
  assert.match(script, /const testerBadgeEl = document\.getElementById\("testerBadge"\);\s*\n\s*if \(testerBadgeEl\)/,
    "the reveal must null-check the injected element");
  assert.match(script, /const modalEl = document\.getElementById\(modalId\);\s*\n\s*if \(!modalEl\) continue;/,
    "the Escape registry must skip a modal that is not on the page");
  const guards = script.match(/\.some\(\(id\) => \{ const el = document\.getElementById\(id\); return el && !el\.classList\.contains\("hidden"\); \}\)/g) || [];
  assert.equal(guards.length, 2,
    "both open-modal guards must tolerate an absent modal");
});

// ---------------------------------------------------------------------------
// The PowerPoint export (2026-09-02). One more format of the same report, so
// the rules it must share with the CSV, the XLSX and the PNG are pinned here
// rather than trusted: the private-comp filter, the one export gate, the
// signed-in door, the always-light palette and the attribution.
test("the PowerPoint export shares the Excel button's door and the one export gate", () => {
  assert.match(html, /<button id="pptxBtn"\s+class="hidden /, "the button ships hidden");
  assert.match(html, /const pb = document\.getElementById\("pptxBtn"\);\s*if \(pb\) pb\.classList\.toggle\("hidden", !on\);/,
    "refreshAccountUI reveals it with the Excel button");
  assert.match(html, /gatedExport\(exportPptx\)/, "wired through gatedExport, which is what consumes an export");
  assert.match(html, /<button id="pptxBtn"[\s\S]{0,600}?<svg[\s\S]{0,600}?PowerPoint\s*<\/button>/,
    "the icon sits inside the button (flashExportDone swaps innerHTML)");
});

test("the PowerPoint export keeps private comps out and says how many it left out", () => {
  const fn = html.match(/async function exportPptx\(\)[\s\S]*?\n  \} \/\/ end exportPptx\n/);
  assert.ok(fn, "index.html must define exportPptx() closed by its end marker");
  assert.match(fn[0], /exportableComps\(\)/, "rows come from exportableComps");
  assert.doesNotMatch(fn[0], /\bincludedComps\(\)/, "never includedComps");
  assert.match(fn[0], /privateIncludedCount\(\)/, "the disclosure counts what was withheld");
  assert.match(fn[0], /from the sender's own records/, "the shared-report wording");
  assert.match(fn[0], /visible only to the report owner/, "the owner wording");
  assert.match(fn[0], /await ensureStaticMap\(\)/, "the map comes from the export raster, never the Leaflet pane");
  assert.match(fn[0], /activeBrand\(\)/, "branding through the one mirror of brandForRender");
  assert.match(fn[0], /Valuation by CompNinja/, "co-branded, never white label");
});

test("every PowerPoint slide carries the CompNinja attribution, and the loader is pinned", () => {
  assert.match(html, /const PPTX_ATTRIBUTION = "Prepared with CompNinja · an automated estimate, not an appraisal\.";/);
  const frame = html.match(/function pptxFrame\(pptx, ctx, title\) \{[\s\S]*?\n  \}\n/);
  assert.ok(frame, "pptxFrame builds every slide");
  assert.match(frame[0], /PPTX_ATTRIBUTION/, "the footer is on the frame, so no slide can omit it");
  assert.match(html, /s\.src = "https:\/\/cdn\.jsdelivr\.net\/npm\/pptxgenjs@4\.0\.1\/dist\/pptxgen\.bundle\.js";/,
    "the library version is pinned");
  const loader = html.match(/function loadPptxGenJs\(\) \{[\s\S]*?\n  \}\n/);
  assert.ok(loader);
  assert.match(loader[0], /pptxGenPromise = null;/, "a failed load nulls the promise so a retry re-attempts");
});

test("the PowerPoint chart palette mirrors theme.js's light tokens", () => {
  // The market-position chart is coloured with var(--token) and is rasterized
  // outside the page's stylesheet, so the export resolves each token itself.
  // A drift here is a chart with a black fill in a broker's deck, and exports
  // are always light (the PNG rule in theme.test.js), so LIGHT is the side.
  const { THEME_TOKENS } = require("../theme");
  const m = html.match(/const PPTX_CHART_VARS = \{([\s\S]*?)\};/);
  assert.ok(m, "index.html must define PPTX_CHART_VARS");
  const entries = [...m[1].matchAll(/"--([a-z0-9-]+)": "(#[0-9a-fA-F]{6})"/g)];
  assert.ok(entries.length >= 5, "the map names the chart's tokens");
  for (const [, name, hex] of entries) {
    assert.ok(THEME_TOKENS[name], "theme.js has no token named " + name);
    assert.equal(hex.toLowerCase(), THEME_TOKENS[name].light.toLowerCase(), "--" + name + " must be theme.js's light value");
  }
  // And every token the chart actually uses is in the map.
  const chart = html.match(/function renderMarketChart\(\)[\s\S]*?getElementById\("chartWrap"\)\.innerHTML = svg;/);
  assert.ok(chart, "index.html must define renderMarketChart()");
  const used = new Set([...chart[0].matchAll(/var\((--[a-z0-9-]+)\)/g)].map((x) => x[1]));
  const mapped = new Set(entries.map(([, name]) => "--" + name));
  for (const v of used) assert.ok(mapped.has(v), "the chart uses " + v + " and PPTX_CHART_VARS does not map it");
});

test("the static map's pins are measured from the LOGICAL origin, not the doubled tile origin", () => {
  // drawStaticMap fetches tiles one zoom deeper than the frame (retina), so
  // its tile origin ox/oy is in doubled pixels, while every pin is projected
  // at the frame's own zoom. Subtracting the doubled origin from a logical
  // projection put every pin ~120,000 px off the canvas, and the PDF and PNG
  // shipped a pinless basemap for a week (2026-08-26 to 2026-09-02) with
  // nothing on screen to say so. Pinned here because the failure is a map
  // that merely looks empty.
  const fn = html.match(/async function drawStaticMap\(pts\) \{[\s\S]*?\n  \}\n/);
  assert.ok(fn, "index.html must define drawStaticMap()");
  assert.match(fn[0], /const px = fit\.cx - SMAP_W \/ 2, py = fit\.cy - SMAP_H \/ 2;/, "a logical origin is derived");
  assert.match(fn[0], /smapCompPin\(ctx, q\.x - px, q\.y - py, p\.num\)/, "comp pins use it");
  assert.match(fn[0], /smapSubjectPin\(ctx, q\.x - px, q\.y - py\)/, "the subject pin uses it");
  assert.doesNotMatch(fn[0], /Pin\(ctx, q\.x - ox/, "no pin subtracts the doubled tile origin");
});

// ----------------------------------------------------------------------------
// Contributions live in the Vault (2026-09-04). The app keeps no copy of the
// list or the public-profile switch, and the submit form's thank-you points at
// the place that has them.
// ----------------------------------------------------------------------------
test("the public-profile switch has one home, Contributions on /comps, and the thank-you points there", () => {
  assert.ok(!html.includes('id="settingsBrokerRow"'), "the Settings panel grew the public-profile switch back");
  assert.ok(!html.includes('id="brokerProfileToggle"'), "a second public-profile toggle in the app");
  assert.ok(!html.includes("/api/broker/profile"), "the app posts the profile route — the Vault's deck owns that switch");
  // Two tips, one per sign-in state. The signed-in one links Contributions
  // on /comps, where the switch is (it linked /vault until 2026-10-13).
  assert.match(html, /id="compTipIn" class="hidden [^"]*"[^>]*>[^<]*<a href="\/comps#contributions"/, "the signed-in tip does not link Contributions");
  assert.match(html, /id="compTipOut"[^>]*>[^<]*your comps/, "the signed-out tip does not say where submissions show up");
  const at = html.indexOf('document.getElementById("compSuccess").classList.remove("hidden");');
  const before = html.slice(at - 400, at);
  assert.match(before, /compTipIn"\)\.classList\.toggle\("hidden", !currentUser\)/, "the success handler does not pick the tip by sign-in state");
});

test("no inline class that sets display can outrank Tailwind's .hidden on an element that toggles it", () => {
  // The whole class of bug: tailwind.css's `.hidden { display: none }` is
  // (0,1,0) and loads BEFORE the inline <style>, so any single-class rule in
  // that block which sets a display of its own — `.dk-strip { display: grid }`,
  // `.pr-cell { display: flex }` — wins on source order, and `classList.add
  // ("hidden")` on that element does nothing. Found 2026-09-16 in the desktop
  // app: a member in no firm got the workspace strip as four empty cells over
  // an empty page, because drawFirmStrip() hid it and the CSS overruled the
  // hide. A firm member never saw it — theirs was filled. The founding tile on
  // the pricing modal had the same fault. Same trap as .deck.hide in
  // vault-page.js and `.ap-stmt tbody.hidden` above, now caught generically:
  // every such class on an element that carries `hidden` in the markup needs
  // a `.cls.hidden { display: none }` companion.
  // @media print blocks are dropped first: .print-only is display:none on
  // screen and block only on paper, a cascade no screen ever sees.
  const stripPrintMedia = (css) => {
    let out = "", i = 0;
    for (;;) {
      const at = css.indexOf("@media print", i);
      if (at === -1) return out + css.slice(i);
      out += css.slice(i, at);
      let j = css.indexOf("{", at), depth = 0;
      for (; j < css.length; j++) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}" && --depth === 0) break;
      }
      i = j + 1;
    }
  };
  const style = stripPrintMedia(html.slice(html.indexOf("<style>"), html.indexOf("</style>")));
  const setsDisplay = {};
  const ruleRe = /(^|[\s,}])\.([a-zA-Z][\w-]*)\s*\{([^}]*)\}/g;
  let m;
  while ((m = ruleRe.exec(style))) {
    const d = m[3].match(/(?:^|;)\s*display\s*:\s*([^;!]+)/);
    if (d && d[1].trim() !== "none") setsDisplay[m[2]] = d[1].trim();
  }
  const tagRe = /<\w+[^>]*\bclass="([^"]*)"[^>]*>/g;
  const offenders = new Set();
  while ((m = tagRe.exec(html))) {
    const cls = m[1].split(/\s+/);
    if (!cls.includes("hidden")) continue;
    for (const c of cls) {
      if (!setsDisplay[c]) continue;
      const companion = new RegExp("\\." + c + "\\.hidden\\s*\\{[^}]*display\\s*:\\s*none");
      if (!companion.test(style)) offenders.add(`.${c} (display: ${setsDisplay[c]})`);
    }
  }
  assert.deepStrictEqual([...offenders], [],
    "each of these outranks .hidden on an element that toggles it; add `.<class>.hidden { display: none; }` beside the rule");
  // And the ones that were found this way stay pinned by name. (The first,
  // .dk-strip, left with the old Home on 2026-10-07; Home's chooser and start
  // cards had the same fault before they shipped.)
  assert.match(style, /\.pr-cell\.hidden \{ display: none; \}/);
  assert.match(style, /\.hm-ch\.hidden \{ display: none; \}/);
  assert.match(style, /\.hm-st\.hidden \{ display: none; \}/);
});

test("the report names the building it values and the comps it used, in Home's words", () => {
  // 2026-10-07: a property is the building you own, manage or are buying; a
  // comp is a past deal you value against. The comp table said "Comparable
  // Properties", which called comps properties.
  assert.ok(html.includes(">Comps Used</h2>"), "the comp table's heading is not Comps Used");
  assert.ok(!html.includes(">Comparable Properties<"), "the comp table calls comps properties again");
  const meta = html.slice(html.indexOf("function renderReportMeta("), html.indexOf("function metaLine("));
  assert.ok(meta.includes('subj.textContent = "Your property";') && meta.indexOf("subj") < meta.indexOf("metaParts(meta)"),
    "the header's first chip must name the building as Your property");
  assert.ok(html.includes(".rd-chip.rd-chip-subj {"), "the Your property chip lost its weight");
  // The PowerPoint export builds its own text, so it says the same thing itself.
  assert.ok(html.includes("s.addText(`Your property · ${metaLine(meta)} · Generated ${dateStr}`"));
  assert.ok(html.includes('"Comps used · leases"') && html.includes('"Comps used · sales"'));
});

test("a Sites deal is given its own report's value once, and never a later report's (2026-10-21)", async () => {
  // Found in review: a deal's report with no likely value left the deal
  // waiting, and the next report opened in the tab was saved onto it.
  const src = html.slice(html.indexOf("async function maybeStampSiteEstimate("), html.indexOf("async function maybeAutoShareToFirm("));
  const posts = [];
  const el = { textContent: "", dataset: {}, classList: { add() {}, remove() {} }, append() {} };
  const ctx = vm.createContext({
    document: { getElementById: () => el, createElement: () => ({}) },
    fetch: async (url, init) => { posts.push([url, JSON.parse(init.body)]); return { ok: true }; },
    currentUser: { id: "u1" }, lastValuation: null, formatUsd: (n) => "$" + n,
  });
  vm.runInContext("var pendingSiteEstimate = null;\n" + src, ctx);
  const run = (code) => vm.runInContext(code, ctx);
  const meta = { address: "5600 W Overland Rd" };
  ctx.meta = meta;
  // Waiting, but this render is not the deal's report: nothing is saved, and it still waits.
  run('pendingSiteEstimate = { siteId: "s1", recentId: "r1" }');
  ctx.lastValuation = { low: 1, likely: 2, high: 3 };
  await run("maybeStampSiteEstimate(meta)");
  assert.deepEqual(posts, []);
  assert.ok(run("pendingSiteEstimate"), "still waiting for its own report");
  // Its own report, with no figure: consumed, nothing saved...
  run("pendingSiteEstimate.ready = true");
  ctx.lastValuation = null;
  await run("maybeStampSiteEstimate(meta)");
  assert.equal(run("pendingSiteEstimate"), null, "consumed whatever came of it");
  // ...so the next report opened in the tab, with a figure, saves nothing either.
  ctx.lastValuation = { low: 1, likely: 2, high: 3 };
  await run("maybeStampSiteEstimate(meta)");
  assert.deepEqual(posts, []);
  // Its own report with a figure: saved once, onto that deal, naming that report.
  run('pendingSiteEstimate = { siteId: "s2", recentId: "r2", ready: true }');
  await run("maybeStampSiteEstimate(meta)");
  await run("maybeStampSiteEstimate(meta)");
  assert.deepEqual(posts, [["/api/sites/update", { id: "s2", estimate: { low: 1, likely: 2, high: 3, report: "r2" } }]]);
  // openHistoryReport marks only its own report ready, and drops the wait if it cannot open it.
  const open = html.slice(html.indexOf("async function openHistoryReport("), html.indexOf("// Put the search form back"));
  assert.match(open, /const forSite = pendingSiteEstimate && r && pendingSiteEstimate\.recentId === r\.recentId;/);
  assert.ok(open.indexOf("if (forSite) pendingSiteEstimate = null;") < open.indexOf("no longer stored"));
  assert.ok(open.indexOf("if (forSite) pendingSiteEstimate.ready = true;") < open.indexOf("renderResults(full.data"));
});

// ----------------------------------------------------------------------------
// Found filming the analyst walkthrough (2026-10-21).
// ----------------------------------------------------------------------------
test("a report /bulk just ran opens as a new report, not as a reopened one", () => {
  // /bulk's one-address run lands through the ?recent= door, which every
  // "Open" of an OLD report also uses, so a report searched seconds earlier
  // opened under "Reopened a saved report. Run a new search for fresh data."
  // ran=1 marks the one door that is not a reopening.
  const door = html.match(/const recentParam = new URLSearchParams\(location\.search\)\.get\("recent"\);[\s\S]*?\n    \}\n/);
  assert.ok(door, "index.html must still read ?recent=");
  assert.match(door[0], /const justRan = qs\.get\("ran"\) === "1";/, "the door reads ran=1");
  assert.match(door[0], /qs\.delete\("ran"\);/, "and takes it off the address, so a reload is a reopening");
  assert.ok(door[0].includes("openHistoryReport({ meta: {}, data: null, ts: 0, recentId: recentParam, justRan });"),
    "and hands it to the report");
  const fn = html.match(/async function openHistoryReport\(r\) \{[\s\S]*?\n  \}\n/);
  assert.ok(fn, "index.html must define openHistoryReport()");
  const said = fn[0].indexOf("Reopened a saved report"), gate = fn[0].indexOf("if (r.justRan) hideStatus();");
  assert.ok(gate > -1 && said > gate, "the reopened notice is said only when the report was not just run");
});

test("the market position chart's two ends are in one precision", () => {
  // formatUsd keeps cents only when there are some, so the strip read
  // "$128.97" at one end and "$155" at the other.
  const chart = html.match(/function renderMarketChart\(\)[\s\S]*?getElementById\("chartWrap"\)\.innerHTML = svg;/);
  assert.ok(chart, "index.html must define renderMarketChart()");
  assert.match(chart[0], /const axisDigits = hi >= 10 \? 0 : 2;/);
  assert.match(chart[0], /formatUsd\(v, \{ minimumFractionDigits: axisDigits, maximumFractionDigits: axisDigits \}\)/,
    "both ends are held to the same digits, not formatUsd's default");
  assert.ok(chart[0].includes("${axisUsd(lo)}</text>") && chart[0].includes("${axisUsd(hi)}</text>"), "both labels use it");
  assert.doesNotMatch(chart[0], /\$\{formatUsd\((lo|hi)\)\}/, "no end falls back to the default precision");
});

// ----------------------------------------------------------------------------
// The bug hunt of 2026-11-10. Eight findings in the report front end, each
// reproduced in a browser before its fix. Every one of them is lifted out of
// the page and RUN here; the source pins beside them only hold a call site.
// ----------------------------------------------------------------------------

// A top-level function of the page's script, by its opening line.
function liftFn(open) {
  const from = html.indexOf(open);
  assert.ok(from > 0, "could not find `" + open.trim() + "` in index.html: renamed or moved?");
  const to = html.indexOf("\n  }\n", from);
  assert.ok(to > from, "could not bound `" + open.trim() + "`");
  return html.slice(from, to + 4);
}

test("a per-acre or per-unit basis counts every sale carrying the metric, with or without a $/SF", () => {
  // The basis read the hero's `saleComps`, which is the $/SF list. Land under
  // $1/SF has no $/SF at all (salePsfOf refuses it, and so does the server's
  // fill), and a multifamily comp quoted per unit often has no building size,
  // so four priced per-acre comps and a typed acreage got three dashes, "No
  // priced sale comps came back" and an offer to run a billed wider search.
  const V = require("../valuation.js");
  const specs = html.match(/const ALT_BASIS = \{[\s\S]*?\n  \};/);
  assert.ok(specs, "could not find ALT_BASIS");
  const asOf = Date.parse("2026-11-10T18:00:00Z");
  const page = (comps, type) => {
    const ctx = vm.createContext({
      numericValue: V.numericValue, valueFromComps: V.valueFromComps, String,
      valuationComps: () => comps, asOfOf: () => asOf, trendPctOf: () => null,
      subjectYearForMatch: () => null, weightOpts: () => ({ propertyType: type }),
    });
    new vm.Script(specs[0] + "\n" + liftFn("  function altBasisCarriers(spec) {") +
      liftFn("  function altBasisRange(meta, subject, saleComps, parsed) {") +
      "\n;this.range = altBasisRange; this.carriers = altBasisCarriers; this.ALT = ALT_BASIS;", { filename: "index.html" }).runInContext(ctx);
    return ctx;
  };

  // Rural land: a price, a lot size, acres and $/acre on every comp.
  const rural = [
    { transaction: "Sale", date: "Mar 2026", size_sqft: "1,742,400", price_or_rate: "$1,200,000", price_per_sqft: "", lot_acres: "40", price_per_acre: "$30,000" },
    { transaction: "Sale", date: "Jan 2026", size_sqft: "1,089,000", price_or_rate: "$875,000", price_per_sqft: "", lot_acres: "25", price_per_acre: "$35,000" },
    { transaction: "Sale", date: "Nov 2025", size_sqft: "2,613,600", price_or_rate: "$1,500,000", price_per_sqft: "", lot_acres: "60", price_per_acre: "$25,000" },
    { transaction: "Sale", date: "Oct 2025", size_sqft: "784,080", price_or_rate: "$720,000", price_per_sqft: "", lot_acres: "18", price_per_acre: "$40,000" },
  ];
  for (const c of rural) assert.ok(isNaN(V.salePsfOf(c)), "the fixture must be land with no usable $/SF, or this proves nothing");
  const land = page(rural, "Land");
  // The hero's $/SF list is EMPTY for this report, and that is what it passes.
  const got = land.range({ type: "Land" }, { details: { lot_acres: "30" } }, [], {});
  assert.ok(got, "four priced per-acre comps and a typed acreage produced no range");
  assert.equal(got.per.length, 4);
  assert.equal(got.qty, 30);
  const want = V.valueFromComps(rural, { subjectSF: 0, asOf, trendPct: null, subjectYear: null, propertyType: "Land",
    readValue: (c) => V.numericValue(c.price_per_acre) });
  assert.deepEqual({ ...got.rr }, { low: want.psfLow, mid: want.psfMid, high: want.psfHigh, trimmed: want.trimmed },
    "the same weighting and indexing as the $/SF headline, over all four");
  assert.ok(got.rr.low >= 25000 && got.rr.high <= 40000 && got.rr.low < got.rr.high);

  // Multifamily quoted per unit, with no building size on any comp.
  const units = [200000, 175000, 210000, 185000, 190000].map((v, i) => ({
    transaction: "Sale", date: "Jan 2026", size_sqft: "", price_per_sqft: "", units: String(24 + i * 6), price_per_unit: "$" + v.toLocaleString("en-US") }));
  const mf = page(units, "Multifamily").range({ type: "Multifamily" }, { details: { units: "48" } }, [], {});
  assert.ok(mf && mf.per.length === 5, "five per-unit comps with no SF are five comps");

  // What has not moved: a lease is not a sale, two comps are not a range, and
  // a type with no such basis has none.
  const withLease = rural.slice(0, 2).concat([{ transaction: "Lease", price_per_acre: "$90,000" }]);
  assert.equal(page(withLease, "Land").carriers(land.ALT.Land).length, 2);
  assert.equal(page(withLease, "Land").range({ type: "Land" }, { details: { lot_acres: "30" } }, [], {}), null);
  assert.equal(land.range({ type: "Industrial" }, { details: {} }, [], {}), null);
  assert.equal(land.range({ type: "Land" }, { details: {} }, [], {}), null, "no acreage, no per-acre range");

  // The no-estimate copy counts from the same list, so it stops saying no
  // priced comps came back when the missing input is only the unit count.
  const hero = html.slice(html.indexOf("  function renderOwnerHero(parsed, meta) {"), html.indexOf("  function sellTodayEstimate("));
  assert.match(hero, /const altCompN = altSpec \? altBasisCarriers\(altSpec\)\.length : 0;/);
  assert.doesNotMatch(liftFn("  function altBasisRange(meta, subject, saleComps, parsed) {"), /saleComps\s*\.\s*(map|filter)/,
    "the $/SF list must not be what a per-acre basis is built from");
});

test("a saved property keeps its report's own date, whatever is saved onto it later", async () => {
  // openPortfolioItem dated the report by the row's updated_at, and the server
  // stamps that on EVERY save, an edited assumption included. One DCF edit
  // on a January report reopened it "Generated November 10" with every comp
  // ten months older: Likely up 5%, most comps "Outside window".
  const open = (item) => {
    const seen = {};
    const fn = new Function("leaveDeskForReport", "acctApi", "hideLoadingCard", "restoreFormFromMeta", "showStatus", "renderResults",
      liftFn("  async function openPortfolioItem(id) {") + "return openPortfolioItem;")(
      () => {}, async () => item, () => {}, () => {}, (text, tone) => { if (tone === "error") seen.error = text; },
      (data, meta) => { seen.meta = meta; });
    return fn("11111111-2222-4333-8444-555555555555").then(() => seen);
  };
  const ran = Date.parse("2026-01-15T17:59:00Z");
  const row = (generatedAt) => ({ id: "p1", updated_at: "2026-11-10T18:00:00.000Z",
    payload: { meta: { address: "950 W Bannock St, Boise, ID", type: "Industrial", ...(generatedAt === undefined ? {} : { generatedAt }) }, data: { comps: [] } } });

  const dated = await open(row(ran));
  assert.equal(dated.error, undefined);
  assert.equal(dated.meta.generatedAt, ran, "the payload's own date wins over the row's last save");
  assert.equal(dated.meta.portfolioId, "p1");
  assert.equal(dated.meta.fromHistory, true);
  assert.equal((await open(row("2026-01-15T17:59:00.000Z"))).meta.generatedAt, ran, "a date written as text is read too");
  // A row saved before the payload carried one: the last save is all there is.
  for (const legacy of [undefined, null, 0, "not a date"]) {
    assert.equal((await open(row(legacy))).meta.generatedAt, Date.parse("2026-11-10T18:00:00.000Z"), "fallback for " + String(legacy));
  }

  // The save that moved it now carries the date instead.
  let timer = null;
  const posts = [];
  const meta = { address: "950 W Bannock St, Boise, ID", type: "Industrial", months: 12, txFocus: "sales", subject: null,
    assumptions: { discountPct: 9 }, curation: null, portfolioId: "p1", fromHistory: true, generatedAt: ran };
  new Function("setTimeout", "clearTimeout", "loadHistory", "writeHistory", "acctApi", "currentUser", "currentMeta", "currentParsed",
    "let assumptionsSaveTimer = null;" + liftFn("  function persistAssumptions() {") + "return persistAssumptions;")(
    (fn) => { timer = fn; return 1; }, () => {}, () => [], () => {}, (method, url, body) => { posts.push([method, url, body]); return Promise.resolve({}); },
    { id: "u1" }, meta, { comps: [] })();
  timer();
  assert.equal(posts.length, 1);
  assert.deepEqual([posts[0][0], posts[0][1], posts[0][2].id, posts[0][2].snapshot], ["POST", "/api/portfolio", "p1", null]);
  assert.equal(posts[0][2].payload.meta.generatedAt, ran, "an assumption save must carry the report's date, or the next open is re-dated");

  // The three other doors that write a report into the portfolio date it too
  // (source pins: each sits inside a handler that needs the whole page).
  assert.match(liftFn("  async function savePortfolioCurrent() {"), /generatedAt: currentMeta\.generatedAt \|\| Date\.now\(\),/);
  const save = html.slice(html.indexOf("  function saveHistory(meta, data) {"), html.indexOf("  function dropLegacyHistoryKeys"));
  assert.ok(save.includes("id: refreshId, payload: { meta: { ...meta, generatedAt: meta.generatedAt || Date.now() }, data }, snapshot: lastValuation,"),
    "a Refresh stores the new report's date");
  assert.ok(liftFn("  async function addRecentToPortfolio(r, btn) {").includes("payload: { meta: full.ts ? { ...full.meta, generatedAt: full.ts } : full.meta, data: full.data },"),
    "a recent search added to the portfolio keeps the day it was run");
});

test("the report's CSV guards a formula-shaped cell the way every other CSV here does", () => {
  // The contacts export, the vault's and bulk's all guard; this one wrote
  // model notes and owner-added comps raw, so "+12% over ask" opened in Excel
  // as #NAME? and =HYPERLINK(...) as a live link.
  const guard = new Function(liftFn("  function csvFormulaGuard(s) {") + "return csvFormulaGuard;")();
  const { guardFormula } = require("../broker-vault.js");
  for (const s of ["=HYPERLINK(\"http://x\",\"deed\")", "+12% over the 2022 sale", "-5% vs ask", "@cap 6.1%", "-1.5", "-", "+", "1.25", "$5,400,000",
    "100 Gowen Rd, Boise, ID", "", "- see lease", "=1+1 Main St", "-.5", "+1"]) {
    assert.equal(guard(s), guardFormula(s), "⚠ csvFormulaGuard and broker-vault.js's guardFormula disagree about " + JSON.stringify(s));
  }
  assert.equal(guard("+12% over ask"), "'+12% over ask");
  assert.equal(guard("-1.5"), "-1.5", "a plain negative number is still a number");

  // And the exporter itself, run: every cell goes through it.
  let csv = null;
  const comps = [
    { address: "=HYPERLINK(\"http://evil.example\",\"View deed\")", notes: "-5% vs ask", cap_rate: "-1.5" },
    { address: "100 Gowen Rd, Boise, ID", notes: "+12% over the 2022 sale; buyer said \"as-is\"", cap_rate: "6.5%" },
    { address: "700 Cole Rd, Boise, ID", notes: "@cap 6.1%\nsecond line", cap_rate: "" },
  ];
  new Function("currentComps", "COLUMNS", "exportableComps", "exportCellValue", "SOURCE_TIERS", "compTier", "curationCounts",
    "reportCurrency", "showUsd", "fmtRate", "privateIncludedCount", "currentMeta", "metaLine", "formatUsd", "lastValuation", "activeBrand",
    "Blob", "URL", "document", "exportFileName", "flashExportDone",
    liftFn("  function csvFormulaGuard(s) {") + liftFn("  function exportCsv() {") + "exportCsv();")(
    comps, [{ key: "address", label: "Address" }, { key: "notes", label: "Notes" }, { key: "cap_rate", label: "Cap Rate" }], () => comps,
    (comp, col) => comp[col.key], {}, () => null, () => ({ total: 3, excluded: 0, added: 0, included: 3 }),
    { code: "USD", rate: null }, false, (r) => r, () => 0, null, () => "", (n) => "$" + n, null, () => null,
    class { constructor(parts) { csv = parts[0]; } }, { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    { createElement: () => ({ click() {} }), getElementById: () => null }, () => "x.csv", () => {});
  assert.deepEqual(csv.split("\r\n"), [
    '"Address","Notes","Cap Rate","Source confidence"',
    '"\'=HYPERLINK(""http://evil.example"",""View deed"")","\'-5% vs ask","-1.5",""',
    '"100 Gowen Rd, Boise, ID","\'+12% over the 2022 sale; buyer said ""as-is""","6.5%",""',
    '"700 Cole Rd, Boise, ID","\'@cap 6.1%\nsecond line","",""',
  ]);
});

test("a lease's end year is read from a typed date, and a far year reaches Later", () => {
  // The Expires box went through numericValue: "6/30/2031" was 6, which is no
  // year, which the card draws as expiring THIS year. A 2060 ground lease was
  // dropped the same way by a 30-year cap. Two leases typed 2031 and 2060
  // read "WALT 0.0 yrs" and 100% of the rent rolling this year, in red.
  const endYear = new Function(liftFn("  function rentRollEndYear(raw, yearNow) {") + "return rentRollEndYear;")();
  const Y = 2026;
  for (const [typed, want] of [
    ["2031", 2031], ["6/30/2031", 2031], ["06/2031", 2031], ["Dec 2031", 2031], ["2031-06-30", 2031], [" 2031 ", 2031],
    ["6/30/31", 2031], ["6-30-31", 2031], ["2060", 2060], ["12/31/2099", 2099], [2031, 2031],
    ["2025", 2025],            // last year: just lapsed, still its own year
    ["2019", null],            // long gone: the card's "this year" clamp takes it, as before
    ["6/30", null],            // June 30th or June 2030: not guessed
    ["20311", null], ["", null], [null, null], ["month to month", null], ["2200", null],
  ]) {
    assert.equal(endYear(typed, Y), want, "Expires typed as " + JSON.stringify(typed));
  }

  // The card's own maths, on what the box now yields.
  const stats = new Function(liftFn("  function rentRollStats(rentRoll, subjectSf) {") + "return rentRollStats;")();
  const now = new Date().getFullYear();
  const st = stats([
    { sf: 30000, rent: 270000, endYear: endYear("6/30/" + (now + 5), now) },
    { sf: 12000, rent: 130000, endYear: endYear(String(now + 34), now) },
  ], 48000);
  assert.deepEqual(st.buckets.map((b) => [b.year, b.count, b.sf]), [[String(now + 5), 1, 30000], ["Later", 1, 12000]]);
  assert.ok(st.walt > 14 && st.walt < 15, "rent-weighted: 67.5% at 5 years and 32.5% at 34, got " + st.walt);

  assert.match(liftFn("  function syncRentRoll() {"), /endYear: rentRollEndYear\(row\.querySelector\("\.rr-end"\)\.value, yearNow\),/,
    "and the box is read through it");
});

test("a price typed as shorthand is refused when a comp is added, never stored unweighted", () => {
  // "$9.5M" read as 9.5: the comp was added, listed "Added by you" with a
  // Match of Strong, given no $/SF, and left out of the range without a word.
  // The debt card's "1.6M" had the same hole until the same day.
  const helpers = liftFn("  function moneyShorthandTail(tail) {") + liftFn("  function isMoneyShorthand(raw) {");
  const short = new Function(helpers + "return isMoneyShorthand;")();
  for (const p of ["$9.5M", "850k", "850K", "9.5 million", "$1.2MM", "4.1 M", "$2 billion", "$25k/month", "12 thousand"]) {
    assert.equal(short(p), true, "shorthand: " + p);
  }
  for (const p of ["$9,500,000", "9500000", "$9.50/SF/yr", "$1.15/SF/mo NNN", "$1.08/SF/month ($12.96/SF/yr)", "$4,100,000 (about 4.1M)",
    "Negotiable", "", null, "3 months free", "1.2 MSF"]) {
    assert.equal(short(p), false, "a figure written out, or not a figure: " + p);
  }

  // The form itself, run. Refused before anything is stored.
  const wire = html.slice(html.indexOf("  (function wireAddComp() {"), html.indexOf("  (function wireUserRead() {"));
  assert.ok(wire.length > 500, "could not find the add-a-comp form's wiring");
  const els = {};
  const el = (id) => (els[id] = els[id] || { value: "", textContent: "", on: {},
    classList: { hidden: true, add() { this.hidden = true; }, remove() { this.hidden = false; }, toggle() { this.hidden = !this.hidden; } },
    addEventListener(type, fn) { this.on[type] = fn; } });
  const V = require("../valuation.js");
  const cur = { added: [] };
  let applied = 0;
  new Function("document", "numericValue", "currentParsed", "currentMeta", "reportCurrency", "compKeyOf", "ensureCuration", "applyCuration", "currentComps",
    helpers + wire)({ getElementById: el }, V.numericValue, {}, {}, { code: "USD" }, (c) => c.address + "|" + c.date + "|" + c.price_or_rate,
    () => cur, () => { applied++; }, []);
  const add = (price) => {
    el("acAddress").value = "1200 S Orchard St, Boise, ID " + price;
    el("acDate").value = "Sep 2026"; el("acSize").value = "50,000"; el("acPrice").value = price; el("acPpsf").value = ""; el("acNotes").value = "";
    el("acTransaction").value = "Sale";
    el("acSubmit").on.click();
  };
  add("$9.5M");
  assert.equal(cur.added.length, 0, "a shorthand price was stored as a comp");
  assert.equal(applied, 0);
  assert.equal(el("acError").textContent, "That price could not be read. Type it in full, like 4,100,000.");
  assert.equal(el("acError").classList.hidden, false);
  assert.equal(el("acPrice").value, "$9.5M", "what was typed is left in the box to be corrected");
  add("$9,500,000");
  assert.equal(cur.added.length, 1);
  assert.equal(cur.added[0].price_per_sqft, "$190", "written out, the same comp is priced and counts");
  assert.equal(applied, 1);
  assert.equal(el("acError").classList.hidden, true);
  add("$12.50/SF/yr");
  assert.equal(cur.added.length, 2, "a rate is not shorthand");

  // One copy of the suffix list: displayMoney refuses through the same function.
  assert.match(liftFn("  function displayMoney(raw) {"), /if \(moneyShorthandTail\(tail\)\) return s;/);
  const money = new Function("reportCurrency", "showUsd", liftFn("  function displayMoney(raw) {") + helpers + "return displayMoney;")({ code: "CAD", rate: 0.75 }, true);
  assert.equal(money("8.1M CAD"), "8.1M CAD", "still refused, not converted to $6");
  assert.equal(money("C$6,000,000"), "$4,500,000");
});

test("a comp dated in ISO on the window's first day is inside the window, in a US time zone", () => {
  // Date.parse reads "2024-11-01" and "2024-11" as UTC, the evening of the
  // 31st anywhere in the US, and the window opens at LOCAL midnight. A vault
  // comp (deal_date is ISO) on the first day wore "Outside window" beside a
  // "Nov 2024" comp that did not. Run in a child so the zone is the test's.
  const { spawnSync } = require("node:child_process");
  const script = "const currentMeta = { months: 24, generatedAt: Date.parse('2026-11-10T18:00:00Z') };\n" +
    "const document = { createElement: () => ({}) };\n" +
    liftFn("  function lookbackCutoff() {") + liftFn("  function compDateLocalMs(dateVal) {") + liftFn("  function outsideWindowBadge(dateVal) {") +
    "console.log(JSON.stringify({ offset: new Date(2024, 10, 1).getTimezoneOffset(), local: compDateLocalMs('2024-11-01') === new Date(2024, 10, 1).getTime()," +
    " month: compDateLocalMs('2024-11') === new Date(2024, 10, 1).getTime(), stamp: compDateLocalMs('2024-11-01T12:00:00Z') === Date.parse('2024-11-01T12:00:00Z')," +
    " badges: ['Nov 2024', '2024-11-01', '2024-11', '2024-11-02', '2024-10-31', 'Oct 2024', 'Active', '', '2024-13-01'].map((d) => !!outsideWindowBadge(d)) }));\n";
  const offsets = {};
  for (const tz of ["America/Los_Angeles", "America/New_York", "UTC"]) {
    const r = spawnSync(process.execPath, ["-"], { input: script, env: { ...process.env, TZ: tz }, encoding: "utf8" });
    assert.equal(r.status, 0, tz + ": " + r.stderr);
    const out = JSON.parse(r.stdout);
    offsets[tz] = out.offset;
    assert.deepEqual(out.badges, [false, false, false, false, true, true, false, false, false], tz + ": which dates are badged Outside window");
    assert.ok(out.local && out.month, tz + ": an ISO date with no time is that day, locally");
    assert.ok(out.stamp, tz + ": a full timestamp is still an instant");
  }
  // The test means nothing if the child ignored TZ and ran all three in one zone.
  assert.ok(offsets["America/Los_Angeles"] > offsets["America/New_York"] && offsets.UTC === 0, "the child did not take its time zone: " + JSON.stringify(offsets));
});

test("Sell today is the hero's Likely when the comps set it", () => {
  // It returned the unrounded $/SF x size, so the DCF card read $6,150,426
  // under a hero of $6,150,000, and the Excel sheet's "Sell today" row, meant
  // only for when it DIFFERS from Likely, was written on every export.
  const V = require("../valuation.js");
  const asOf = Date.parse("2026-11-10T18:00:00Z");
  const comps = [
    { transaction: "Sale", date: "Mar 2025", size_sqft: "45,000", price_per_sqft: "$120", source_type: "public_record" },
    { transaction: "Sale", date: "Nov 2024", size_sqft: "61,000", price_per_sqft: "$130", source_type: "public_record" },
    { transaction: "Sale", date: "Jan 2026", size_sqft: "47,500", price_per_sqft: "$110", source_type: "public_record" },
    { transaction: "Sale", date: "Aug 2025", size_sqft: "49,000", price_per_sqft: "$125", source_type: "listing" },
  ];
  // `nl` stands in for netLeaseValuation: null on every report that is not a
  // net-leased subject, which is every case here but the last block.
  // `blend` stands in for ownSaleBlend, the page's one wrapper around
  // VALUATION.valueWithOwnSale: null (no sale was weighed) unless a case below
  // hands it one, which is every report before 2026-11-27.
  const leads = (own) => !!own && own.anchored && own.weight >= V.OWN_SALE_LEADS_AT;
  const sellWith = (list, cap, nl, blend) => new Function("subjectRangeFromMeta", "numericValue", "valueFromComps", "valuationComps", "asOfOf", "trendPctOf",
    "subjectYearForMatch", "weightOpts", "subjectCapRate", "netLeaseValuation", "ownSaleBlend", "ownSaleLeads",
    liftFn("  function sellTodayEstimate(parsed, meta) {") + "return sellTodayEstimate;")(
    () => ({ min: 48000, max: 48000 }), V.numericValue, V.valueFromComps, () => list, () => asOf, () => 3.5,
    () => null, () => ({ propertyType: "Industrial" }), () => cap, () => nl || null, blend || (() => null), leads);
  const hero = V.valueFromComps(comps, { subjectSF: { min: 48000, max: 48000 }, asOf, trendPct: 3.5, subjectYear: null, propertyType: "Industrial" });
  assert.notEqual(hero.mid, hero.psfMid * 48000, "the fixture must be one where the rounding shows, or this proves nothing");
  const sell = sellWith(comps, null)({}, { subject: {} });
  assert.deepEqual(sell, { value: hero.mid, source: "comp-based likely value" });
  // exportXlsx's own test for writing the extra row, on these figures.
  assert.equal(Math.round(sell.value) !== Math.round(hero.mid), false, "the sheet would list a second likely value");

  // The income fallbacks are untouched: no comps, an NOI and a cap range.
  const income = sellWith([], null)({ market_cap_rate_range: { low: "6", high: "8" } }, { subject: { noi: 480000 } });
  assert.equal(income.source, "income-approach midpoint");
  assert.equal(Math.round(income.value), Math.round(Math.sqrt((480000 / 0.08) * (480000 / 0.06))));
  assert.deepEqual(sellWith([], 6)({}, { subject: { noi: 480000 } }), { value: 8000000, source: "income approach at your cap rate" });
  assert.equal(sellWith([], null)({}, { subject: {} }), null);

  // A net-leased subject sells on its lease: the hero's own Likely with an
  // NOI, and NOTHING without one, even though these comps would price it per
  // square foot. Quoting that figure is what the mode exists to stop.
  const band = { low: 6, mid: 6.5, high: 7.25 };
  assert.deepEqual(sellWith(comps, null, { band, source: "comps", noi: 180000, values: { low: 2475000, likely: 2775000, high: 3000000 } })({}, { subject: { noi: 180000 } }),
    { value: 2775000, source: "net-lease income value" });
  assert.equal(sellWith(comps, null, { band, source: "comps", noi: null, values: null })({}, { subject: {} }), null);

  // THE BUILDING'S OWN SALE (2026-11-27). The hero leans on it, so "sell
  // today" has to as well, through the same wrapper and in the hero's order,
  // or the DCF card sells at the comps' figure under a headline that does not.
  const SALE = { date: "Jun 2026", price: "$4,100,000", source_url: "https://news.example.com/deal", source_type: "news",
    address: "100 Main St, Boise, ID", size_sqft: "48000", basis: "arms_length", settled: 1 };
  const OPTS = { asOf, trendPct: 3.5, propertyType: "Industrial", subjectAddresses: ["100 Main St, Boise, ID"], subjectSize: 48000 };
  const seen = [];
  const blend = (sale) => (comp) => { seen.push(comp); return V.valueWithOwnSale(comp, sale, OPTS); };
  const want = V.valueWithOwnSale({ low: hero.low, mid: hero.mid, high: hero.high }, SALE, OPTS);
  assert.equal(want.anchored, true, "the fixture's sale must be one the rule leans on");
  assert.notEqual(want.mid, hero.mid, "and it must move the figure, or this proves nothing");
  assert.deepEqual(sellWith(comps, null, null, blend(SALE))({}, { subject: {} }),
    { value: want.mid, source: "likely value, led by its own sale" });
  assert.deepEqual(seen[0], { low: hero.low, mid: hero.mid, high: hero.high }, "the comps' own three figures are what the sale is weighed against");
  // A sale the rule refuses changes nothing: the comps' figure and its old label.
  assert.deepEqual(sellWith(comps, null, null, blend({ ...SALE, basis: "portfolio" }))({}, { subject: {} }),
    { value: hero.mid, source: "comp-based likely value" });
  // With no comps the sale stands alone, AHEAD of the income lines (the
  // hero's own order), and one priced comp is not a comps figure.
  const alone = sellWith([], null, null, blend(SALE))({ market_cap_rate_range: { low: "6", high: "8" } }, { subject: { noi: 480000 } });
  assert.equal(alone.source, "its own reported sale, at today's prices");
  assert.equal(alone.value, V.valueWithOwnSale(null, SALE, OPTS).mid);
  seen.length = 0;
  sellWith([comps[0]], null, null, blend(SALE))({}, { subject: {} });
  assert.equal(seen[0], null, "one priced sale is handed over as no comps figure, the hero's two-comp floor");
});

test("the report tab's map re-measure survives the map being dropped under it", () => {
  // renderResults calls setReportTab("report") and THEN renderMap, which
  // removes the last report's map; a report with no coordinates leaves it
  // null, and the 50ms timer threw "Cannot read properties of null".
  const el = () => ({ classList: { toggle() {} }, setAttribute() {}, className: "", tabIndex: 0 });
  let timer = null;
  const page = new Function("document", "setTimeout", "renderAnalysisCluster", "syncReportNav", "currentParsed", "currentMeta",
    "let mapInstance = null, measured = 0;" + liftFn("  function setReportTab(which) {") +
    "return { tab: setReportTab, map: (on) => { mapInstance = on ? { invalidateSize() { measured++; } } : null; }, measured: () => measured };")(
    { getElementById: el }, (fn) => { timer = fn; }, () => {}, () => {}, null, null);
  page.map(true);
  page.tab("report");
  assert.ok(timer, "a report tab with a map on screen schedules the re-measure");
  page.map(false);
  assert.doesNotThrow(timer);
  assert.equal(page.measured(), 0);
  timer = null;
  page.map(true);
  page.tab("report");
  timer();
  assert.equal(page.measured(), 1, "a map that is still there is re-measured");
  timer = null;
  page.tab("analysis");
  assert.equal(timer, null, "the analysis tab has no map to measure");
});

// ----------------------------------------------------------------------------
// Size restatement (2026-11-15). valuation.js restates a commercial comp's
// $/SF at the subject's size before the range is taken; the table still shows
// the raw figure, so the adj mark has to carry the counted one and the reason.
// ----------------------------------------------------------------------------

test("the adj mark carries the figure a comp counts as, and names what moved it", () => {
  const V = require("../valuation.js");
  const asOf = Date.parse("2026-11-10T18:00:00Z");
  const usd = (v) => "$" + Math.round(v).toLocaleString("en-US");
  const noteFor = (type, trend, subjSF, subjYear) => new Function(
    "countedPsf", "asOfOf", "trendPctOf", "subjectSizeForMatch", "subjectYearForMatch", "yearOf", "numericValue", "formatUsd",
    liftFn("  function countedPsfOf(comp, meta, parsed) {") + liftFn("  function indexedPsfNote(comp, meta, parsed) {")
    + "return (comp) => indexedPsfNote(comp, { type: " + JSON.stringify(type) + " }, { annual_price_trend_pct: " + JSON.stringify(trend) + " });")(
    V.countedPsf, () => asOf, () => trend, () => subjSF, () => (subjYear == null ? null : subjYear), V.yearOf, V.numericValue, usd);
  const big = { transaction: "Sale", date: "Oct 2026", size_sqft: "80,000", price_per_sqft: "$100", source_type: "public_record" };
  const old = { transaction: "Sale", date: "Nov 2024", size_sqft: "20,000", price_per_sqft: "$100", source_type: "public_record" };

  // Size only: a comp four times the subject's size counts 4^0.2 higher.
  const sized = noteFor("Industrial", null, 20000)(big);
  assert.equal(sized, "Counts as $132/SF in the valuation, not $100/SF: restated at your 20,000 SF "
    + "(this one is larger, and larger buildings sell for less per SF).");
  assert.match(noteFor("Industrial", null, 320000)(big), /^Counts as \$76\/SF .*this one is smaller/);

  // Time only keeps the sentence it always had, word for word.
  assert.equal(noteFor("Industrial", 5, 20000)(old),
    "Counts as $110/SF in the valuation: indexed from $100/SF to the report date at the market's +5%/yr trend.");

  // Both: one figure, both reasons, in the order the math applies them.
  const both = noteFor("Industrial", 5, 20000)(Object.assign({}, old, { size_sqft: "80,000" }));
  assert.match(both, /^Counts as \$146\/SF in the valuation, not \$100\/SF: indexed to the report date at the market's \+5%\/yr trend, then restated at your 20,000 SF/);

  // Nothing moved it: no mark. A house, a same-size comp, no subject size, a lease.
  assert.equal(noteFor("Residential", null, 2000)(Object.assign({}, big, { size_sqft: "8,000" })), "");
  assert.equal(noteFor("Industrial", null, 80000)(big), "");
  assert.equal(noteFor("Industrial", null, 0)(big), "");
  assert.equal(noteFor("Industrial", 5, 20000)(Object.assign({}, old, { transaction: "Lease" })), "");

  // The figure on the mark is the figure the range was taken over.
  const hero = V.valueFromComps([big], { subjectSF: 20000, asOf, trendPct: null, propertyType: "Industrial" });
  assert.equal(usd(hero.psfMid), "$132");

  // Age (2026-12-01): a comp older than the subject is raised toward its
  // vintage, about 1% a year of the gap. Same size, no trend: age alone.
  const built1990 = { transaction: "Sale", date: "Oct 2026", size_sqft: "20,000", price_per_sqft: "$100", year_built: "1990", source_type: "public_record" };
  assert.equal(noteFor("Industrial", null, 20000, 2020)(built1990),
    "Counts as $135/SF in the valuation, not $100/SF: raised for age (built in 1990, your building in 2020, "
    + "and newer buildings sell for more per SF).");
  // A comp as new as the subject or newer is never moved, and nor is one with no year.
  assert.equal(noteFor("Industrial", null, 20000, 1990)(Object.assign({}, built1990, { year_built: "2015" })), "");
  assert.equal(noteFor("Industrial", null, 20000, 2020)(Object.assign({}, built1990, { year_built: "" })), "");
  assert.equal(noteFor("Industrial", null, 20000, null)(built1990), "");
  // Houses are not restated for age.
  assert.equal(noteFor("Residential", null, 20000, 2020)(built1990), "");
  // All three, in the order the math applies them.
  const all = noteFor("Industrial", 5, 20000, 2020)(Object.assign({}, old, { size_sqft: "80,000", year_built: "1990" }));
  assert.match(all, /: indexed to the report date at the market's \+5%\/yr trend, then restated at your 20,000 SF \(this one is larger, [^)]*\), then raised for age \(built in 1990, your building in 2020, /);
  // And the aged figure is the one the range is taken over.
  const agedHero = V.valueFromComps([built1990], { subjectSF: 20000, subjectYear: 2020, asOf, trendPct: null, propertyType: "Industrial" });
  assert.equal(usd(agedHero.psfMid), "$135");
});

test("the mechanics sentence and the legend name exactly the adjustments the math made", () => {
  assert.match(html, /const sizeRestated = !!\(val && val\.sizeRestated > 0\);/);
  assert.match(html, /const ageRestated = !!\(val && val\.ageRestated > 0\);/);
  assert.match(html, /restated at your building's size, `\s*\+ `because larger buildings sell for less per SF`/);
  assert.match(html, /a comp older than your building is raised toward its year built, `\s*\+ `because newer buildings sell for more per SF`/);
  assert.match(html, /\(sizeRestated \|\| ageRestated \? " \(adj in the table shows each adjusted figure\)\."/);
  // The legend's words, run.
  const words = new Function(liftFn("  function adjustedWords(kinds) {") + "return adjustedWords;")();
  assert.equal(words(["time", false, false]), "time-adjusted");
  assert.equal(words([false, "size", false]), "size-adjusted");
  assert.equal(words([false, false, "age"]), "age-adjusted");
  assert.equal(words(["time", "size", false]), "time- and size-adjusted");
  assert.equal(words(["time", "size", "age"]), "time-, size- and age-adjusted");
  assert.match(html, /adjustedWords\(\[timed && "time", sized && "size", aged && "age"\]\)/);
});

test("under a size-restated band the ticks and the outlier chip both read the counted figure", () => {
  // Raw ticks under a restated band put the whole tint past the last comp on
  // the sample report (74,000 SF subject, every comp larger). The scatter and
  // the chip are a pair, so they switch together, off one flag.
  assert.match(html, /trimmed: val\.trimmed,\s*restated: val\.sizeRestated > 0 \|\| val\.ageRestated > 0,\s*sized: val\.sizeRestated > 0, aged: val\.ageRestated > 0, middle: !!val\.middle \}/);
  assert.match(html, /const restatedTicks = psfBand && psfBand\.restated\s*\? saleComps\.map\(\(x\) => \(countedPsf\(x\.comp, \{/);
  // The ticks are counted with the year valueFromComps was handed, or an
  // aged band would sit over unaged ticks.
  assert.match(html, /subjectSF: sizeR,\s*subjectYear: subjectYearForMatch\(parsed\), propertyType: meta\.type,/);
  assert.match(html, /function countedPsfOf\(comp, meta, parsed\) \{\s*return countedPsf\(comp, \{[^}]*subjectYear: subjectYearForMatch\(parsed\)/);
  assert.match(html, /renderCompScatter\(restatedTicks \|\| ppsfs, scatBand, \{[^}]*counted: !!restatedTicks,/);
  // Without the building's own sale the band is the comps' own (rr); with it,
  // the estimate's own range per square foot, so the mark still reads Likely.
  assert.match(html, /lab\.textContent = "Likely";/, "the mark reads Likely, with or without the building's own sale");
  assert.match(html, /const scatBand = led && sfMid > 0\s*\? \{ low: own\.low \/ sfMid, mid: own\.mid \/ sfMid, high: own\.high \/ sfMid, trimmed: rr\.trimmed \}\s*: rr;/);
  assert.match(html, /const counted = currentPsfBand\.restated \? countedPsfOf\(comp, currentMeta, currentParsed\) : null;/);
  assert.match(html, /VALUATION\.outlierOf\(counted \? counted\.value : salePsfOf\(comp\), currentPsfBand\)/);

  // The scatter, run: restated ticks sit inside the axis with the band among
  // them, and the note says the ticks are counted figures.
  const nodes = {};
  const el = (id) => (nodes[id] = nodes[id] || {
    id, style: {}, textContent: "", innerHTML: "", className: "", children: [],
    classList: { add() {}, remove() {} }, setAttribute(k, v) { this[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
  });
  const run = new Function("document", liftFn("  function renderCompScatter(values, band, opts) {") + "return renderCompScatter;")({
    getElementById: el, createElement: () => ({ style: {}, className: "", textContent: "" }),
  });
  const band = { low: 112, mid: 122, high: 129, trimmed: true };
  run([119, 119, 127, 131], band, { fmt: (v) => "$" + v + "/SF", unitPhrase: "$/SF", counted: true });
  assert.match(nodes.ownerScatterNote.textContent, /at the \$\/SF it counts as at your building's size \(adj in the table\)\. /);
  const tint = nodes.ownerScatterStrip.children.find((c) => c.className === "rd-scat-band");
  assert.ok(parseFloat(tint.style.left) === 0 && parseFloat(tint.style.width) < 100, "the band starts at the axis and ends inside it");
  run([105, 110, 115, 122], band, { fmt: (v) => "$" + v + "/SF", unitPhrase: "$/SF" });
  assert.match(nodes.ownerScatterNote.textContent, /at its own \$\/SF\. /);
  // Raised for age, the note says where the ticks stand.
  run([119, 119, 127, 131], band, { fmt: (v) => "$" + v + "/SF", unitPhrase: "$/SF", counted: true, countedAt: "at your building's age" });
  assert.match(nodes.ownerScatterNote.textContent, /at the \$\/SF it counts as at your building's age \(adj in the table\)\. /);
  const at = new Function(liftFn("  function countedAtPhrase(band) {") + "return countedAtPhrase;")();
  assert.equal(at({ sized: true, aged: false }), "at your building's size");
  assert.equal(at({ sized: false, aged: true }), "at your building's age");
  assert.equal(at({ sized: true, aged: true }), "at your building's size and age");
  assert.match(html, /counted: !!restatedTicks, countedAt: countedAtPhrase\(psfBand\),/);
});

test("a restated Likely is labelled as the median at your size, on screen and in the Excel sheet", () => {
  // The table footer prints the plain median of the $/SF column as "Median of
  // N sale comps". Calling the restated figure "comp median" too put two
  // medians 8% apart on the sample report.
  const label = new Function(liftFn("  function restatedMedianLabel(band, excel) {") + "return restatedMedianLabel;")();
  assert.equal(label(null), "comp median");
  assert.equal(label({ restated: false }), "comp median");
  assert.equal(label({ restated: true, sized: true, aged: true }), "median at your size");
  assert.equal(label({ restated: true, sized: true, aged: false }), "median at your size");
  assert.equal(label({ restated: true, sized: false, aged: true }), "adjusted median");
  assert.equal(label({ restated: false }, true), "Comp median $/SF");
  assert.equal(label({ restated: true, sized: true }, true), "Median $/SF at your size");
  assert.equal(label({ restated: true, sized: false, aged: true }, true), "Adjusted median $/SF");
  // Since 2026-12-03 a commercial Likely is the middle of the comps, not their
  // median (valuation.js LIKELY_MIDDLE), and the band says so.
  assert.equal(label({ restated: false, middle: true }), "middle of the comps");
  assert.equal(label({ restated: true, sized: true, middle: true }), "middle at your size");
  assert.equal(label({ restated: true, sized: false, aged: true, middle: true }), "adjusted middle");
  assert.equal(label({ restated: false, middle: true }, true), "Middle of the comps $/SF");
  assert.equal(label({ restated: true, sized: true, middle: true }, true), "Middle $/SF at your size");
  assert.equal(label({ restated: true, sized: false, aged: true, middle: true }, true), "Adjusted middle $/SF");
  assert.match(html, /sized: val\.sizeRestated > 0, aged: val\.ageRestated > 0, middle: !!val\.middle \}/);
  assert.match(html, /setPpsf\("ownerMidPpsf", "at " \+ ppsf0\(rr\.mid\) \+ "\/SF · " \+ restatedMedianLabel\(psfBand\)\);/);
  assert.match(html, /\[restatedMedianLabel\(currentPsfBand, true\), xlsxMoney\(lastValuation\.median_psf\)\]/);
  // The portfolio snapshot posted to the server keeps exactly its four fields.
  // Since 2026-11-27 the three dollar figures are the blend with the
  // building's own sale when one was weighed (`led`), else the comps' own;
  // median_psf is the comps' median either way.
  const snap = html.match(/lastValuation = \{\s*low: led \? own\.low : val\.low,\s*likely: led \? own\.mid : val\.mid,\s*high: led \? own\.high : val\.high,\s*median_psf: [^}]*\};/);
  assert.ok(snap, "the $/SF branch's lastValuation literal moved");
  assert.doesNotMatch(snap[0], /restated/);
  assert.match(snap[0], /median_psf: Math\.round\(rr\.mid \* 100\) \/ 100,/, "median_psf is still the comps' own median");
});

test("the copy that names the range's share of the comps agrees with the band valuation.js takes", () => {
  // The band went from the quartiles to the 15th-85th percentile on
  // 2026-11-16. Every sentence that says how much of the comp set Low to High
  // holds has to say the band's own share, or it is untrue the day one moves.
  const V = require("../valuation.js");
  const share = Math.round((V.BAND_HIGH_PCT - V.BAND_LOW_PCT) * 100);
  assert.equal(share, 70);
  assert.match(html, new RegExp("the middle " + share + "% of these comps still spans"));
  assert.doesNotMatch(html, /the middle half of these comps/);
  const home = require("../home-page.js").renderHomePageBody({ pricing: { minSeats: 2, firmSeat: 0, monthly: 0 } });
  assert.match(home, new RegExp("Low and High bound the weighted middle " + share + "%\."));
  // Leases are a different range with its own rule (rentFromComps, plain
  // quartiles), and its sentence still says so.
  assert.match(html, /middle half of them; rates quoted monthly/);
});

test("the spread verdict says the same thing about the same comps under the wider band", () => {
  // "The comps agree closely" is a statement about the comps, not about which
  // percentiles bound the range. The bars were set against the quartiles; the
  // 15th-85th band runs about 1.54x as wide over the same comps, so with the
  // old bars nearly every report read "wide".
  const sale = html.match(/const spreadPhrase = spreadRatio <= (0\.\d+) \? "The comps agree closely\."\s*: spreadRatio <= (0\.\d+) \? "A typical spread for this market\."/g);
  assert.equal(sale.length, 2, "one verdict for sales, one for leases");
  assert.match(sale[0], /<= 0\.23 [\s\S]*<= 0\.54 /, "sales: the bars for the 15th-85th band");
  assert.match(sale[1], /<= 0\.15 [\s\S]*<= 0\.35 /, "leases: rentFromComps still takes the quartiles");

  // Run it: a comp set at each old bar lands on the same side of each new one.
  const V = require("../valuation.js");
  const quartiles = (vals) => {
    const s = vals.slice().sort((a, b) => a - b), n = s.length;
    const q = (p) => { const x = p * n - 0.5, i = Math.max(0, Math.min(n - 2, Math.floor(x))); return s[i] + (x - i) * (s[i + 1] - s[i]); };
    return (q(0.75) - q(0.25)) / q(0.5);
  };
  const verdict = (r, close, typical) => (r <= close ? "close" : r <= typical ? "typical" : "wide");
  // Twelve comps on a bell curve around $100/SF, at five amounts of scatter.
  const z = [-1.6, -1.1, -0.75, -0.5, -0.25, -0.08, 0.08, 0.25, 0.5, 0.75, 1.1, 1.6];
  const widthOf = (sd) => { const b = V.robustPpsfRange(z.map((k) => 100 + k * sd)); return (b.high - b.low) / b.mid; };
  for (const [sd, want] of [[5, "close"], [9, "close"], [16, "typical"], [22, "typical"], [40, "wide"]]) {
    assert.equal(verdict(quartiles(z.map((k) => 100 + k * sd)), 0.15, 0.35), want, "fixture, sd " + sd);
    assert.equal(verdict(widthOf(sd), 0.23, 0.54), want, "new band, sd " + sd);
  }
  // And the old bars would have moved two of the five: comps that agree
  // closely read as merely typical, and a typical set as wide.
  assert.equal(verdict(widthOf(9), 0.15, 0.35), "typical");
  assert.equal(verdict(widthOf(22), 0.15, 0.35), "wide");
});

// --- Net lease mode (2026-11-23) ---------------------------------------------
// A Retail subject whose center type is "Single-tenant NNN" is valued on the
// cap rates its comps traded at, not their $/SF. The math is valuation.js's
// (test/valuation.test.js); these hold the page to using it everywhere it
// quotes the value.

function netLeasePage(comps) {
  const V = require("../valuation.js");
  return new Function("isNetLease", "capRateBand", "netLeaseValue", "heroRound", "numericValue", "valuationComps",
    liftFn("  function netLeaseOn(meta) {") + liftFn("  function netLeaseValuation(parsed, meta) {") + liftFn("  function capRateText(v) {")
    + "return { on: netLeaseOn, value: netLeaseValuation, text: capRateText };")(
    V.isNetLease, V.capRateBand, V.netLeaseValue, V.heroRound, V.numericValue, () => comps);
}

test("net lease mode: the comps' cap rates value the income, and say where the range came from", () => {
  const sale = (cap) => ({ transaction: "Sale", cap_rate: cap, price_per_sqft: "$400", size_sqft: "3,000" });
  const meta = (over) => ({ type: "Retail", txFocus: "both", subject: { details: { center_type: "Single-tenant NNN" }, ...over } });
  const page = netLeasePage([sale("6%"), sale("6.5%"), sale("7.25%"), sale("")]);

  // With an NOI: dollars, rounded the way the hero rounds, the lowest rate
  // giving the High figure.
  const withNoi = page.value({}, meta({ noi: 180000 }));
  assert.equal(withNoi.source, "comps");
  assert.equal(withNoi.band.n, 3);
  assert.deepEqual(withNoi.values, { low: 2475000, likely: 2775000, high: 3000000 });

  // Without one: the rates, and no dollars.
  const noNoi = page.value({}, meta({}));
  assert.equal(noNoi.values, null);
  assert.deepEqual([noNoi.band.low, noNoi.band.mid, noNoi.band.high], [6, 6.5, 7.25]);

  // Not the mode: another center type, another property type, a leases-only search.
  assert.equal(page.value({}, { type: "Retail", subject: { noi: 180000, details: { center_type: "Strip center" } } }), null);
  assert.equal(page.value({}, { type: "Industrial", subject: { noi: 180000, details: { center_type: "Single-tenant NNN" } } }), null);
  assert.equal(page.value({}, { ...meta({ noi: 180000 }), txFocus: "leases" }), null);
  assert.equal(page.value({}, null), null);
  assert.equal(page.text(6.5), "6.50%");
  assert.equal(page.text(7.254), "7.25%");
});

test("net lease mode: too few comps with a rate falls back to the market's range, and to nothing without one", () => {
  const sale = (cap) => ({ transaction: "Sale", cap_rate: cap });
  const meta = { type: "Retail", txFocus: "sales", subject: { noi: 100000, details: { center_type: "Single-tenant NNN" } } };
  const page = netLeasePage([sale("6%"), sale("7%"), sale("")]);
  const market = page.value({ market_cap_rate_range: { low: "6.25%", high: "7.25%" } }, meta);
  assert.equal(market.source, "market", "the copy must not credit the comps with a range they did not supply");
  assert.equal(market.band.n, 0);
  assert.equal(market.values.low, 1375000, "100,000 / 7.25% = 1,379,310, shown to the nearest 25,000 like every hero total");
  assert.equal(market.values.high, 1600000);
  // No rates and no market range: not this mode's report at all, so the
  // ordinary Retail branches value it.
  assert.equal(page.value({}, meta), null);
  assert.equal(page.value({ market_cap_rate_range: { low: "", high: "" } }, meta), null);
  assert.equal(page.value({ market_cap_rate_range: { low: "8%", high: "6%" } }, meta), null, "an inverted range is not read");
});

test("net lease mode: every surface that quotes the value reads the one computation", () => {
  const hero = html.slice(html.indexOf("  function renderOwnerHero(parsed, meta) {"), html.indexOf("  function sellTodayEstimate(parsed, meta) {"));
  // It leads the chain, ahead of the $/SF branch.
  assert.match(hero, /const nl = netLeaseValuation\(parsed, meta\);/);
  assert.match(hero, /if \(nl && nl\.values\) \{[\s\S]+?\} else if \(nl\) \{[\s\S]+?\} else if \(sfUsable && !leadWithAlt\) \{/);
  const withNoi = hero.slice(hero.indexOf("if (nl && nl.values) {"), hero.indexOf("} else if (nl) {"));
  const noNoi = hero.slice(hero.indexOf("} else if (nl) {"), hero.indexOf("} else if (sfUsable && !leadWithAlt) {"));
  // Dollars only where an income was typed; a rate is never stored as a value.
  assert.match(withNoi, /lastValuation = \{ low: v\.low, likely: v\.likely, high: v\.high, median_psf: null \};/);
  assert.doesNotMatch(noNoi, /lastValuation =/, "a cap rate is not a value: the snapshot, the collateral card and the exports mean dollars");
  // The $/SF band's chips and scatter describe a range neither ledger uses.
  for (const b of [withNoi, noNoi]) {
    assert.match(b, /currentPsfBand = null;/);
    assert.match(b, /if \(fromComps\) renderCompScatter\(b\.rates, b, \{ fmt: capRateText, unitPhrase: "cap rate" \}\);/);
  }
  // The highest rate is the LOW value.
  assert.match(withNoi, /setPpsf\("ownerLowPpsf", "at a " \+ capRateText\(b\.high\) \+ " cap rate"\);/);
  assert.match(withNoi, /setPpsf\("ownerHighPpsf", "at a " \+ capRateText\(b\.low\) \+ " cap rate"\);/);
  // The $/SF figure survives as a cross-check that says what it is, and with
  // no income line beside it, never as the statement's only number.
  assert.match(hero, /Net-leased properties rarely trade on this/);
  assert.match(withNoi, /netLeasePsfEntry\(true\)/);
  assert.match(noNoi, /netLeasePsfEntry\(false\)/);
  // The generic $/SF ask sentence does not follow a cap-rate ledger.
  assert.match(hero, /if \(askGap && askGap\.skewed && !netLeaseHero\) \{/);
  // Never an appraisal, in either branch's own words.
  assert.match(withNoi, /Not an appraisal and not a broker opinion of value\./);
  assert.match(noNoi, /Not an appraisal and not a broker opinion of value\./);

  // Sell today, the comparison card and the Excel sheet go through it too.
  const sell = liftFn("  function sellTodayEstimate(parsed, meta) {");
  assert.match(sell, /const nl = netLeaseValuation\(parsed, meta\);\s*if \(nl\) return nl\.values \? \{ value: nl\.values\.likely, source: "net-lease income value" \} : null;/);
  const compare = liftFn("  function renderComparison(parsed) {");
  assert.match(compare, /if \(netLeaseValuation\(parsed, currentMeta\)\) \{\s*return renderNetLeaseComparison\(parsed, card\);/);
  assert.ok(compare.indexOf("renderNetLeaseComparison") < compare.indexOf('"Your Property $/SF"'), "asked before the $/SF card is drawn");
  assert.match(html, /const nlX = netLeaseValuation\(currentParsed, currentMeta\);/);
  assert.match(html, /\["Basis", "Net operating income ÷ cap rate \(net lease\)"\]/);
});

test("net lease mode: the NOI stays in the browser", () => {
  // Rule 6. The mode adds no request and no stored field: it reads
  // meta.subject.noi, which /api/comps never receives and /api/share strips.
  const fn = liftFn("  function netLeaseValuation(parsed, meta) {") + liftFn("  function renderNetLeaseComparison(parsed, card) {");
  assert.doesNotMatch(fn, /fetch\(|acctApi\(|localStorage|sessionStorage/);
});

test("the hero's confidence line says the grade in words, only for a comps-led $/SF figure", () => {
  // valuation.js confidenceGrade decides the grade; drawConfidence says it.
  // No percentage ever reaches the page, and a Low says what to do.
  const fns = liftFn("  function confidenceSentence(g) {") + liftFn("  function drawConfidence(g) {");
  const tags = html.match(/const CONFIDENCE_TAGS = \{[^}]*\};/);
  assert.ok(tags, "could not find CONFIDENCE_TAGS");
  const el = { textContent: "", children: [], classList: { set: new Set(["hidden"]), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); } },
    appendChild(n) { this.children.push(n); this.textContent += n.textContent; } };
  const doc = { getElementById: (id) => (id === "ownerConfidence" ? el : null),
    createElement: () => ({ textContent: "", className: "", title: "" }),
    createTextNode: (t) => ({ textContent: t }) };
  const draw = new Function("document", tags[0] + fns + "return drawConfidence;")(doc);
  const say = (g) => { el.children = []; draw(g); return el.classList.set.has("hidden") ? null : el.textContent; };
  assert.equal(say(null), null);
  assert.equal(say({ level: "high", reason: "closings", closedShare: 0.8, askShare: 0, distMed: 2.4 }),
    "Higher confidence Most of the weight is on closed sales from public records, broker-verified deals or the news, a median of 2 miles away.");
  assert.equal(el.children[0].className, "conf-tag high");
  assert.match(el.children[0].title, /never an appraisal/);
  assert.equal(say({ level: "high", reason: "closings", closedShare: 1, askShare: 0, distMed: null }),
    "Higher confidence Most of the weight is on closed sales from public records, broker-verified deals or the news.");
  assert.match(say({ level: "medium", reason: "mixed", closedShare: 0.3, askShare: 0.2, distMed: 3 }), /^Medium confidence Closed sales carry only part of the weight/);
  assert.match(say({ level: "medium", reason: "mixed", closedShare: 0.7, askShare: 0, distMed: 7.2 }), /a median of 7 miles away, so read the range as a guide\.$/);
  for (const [reason, words] of [["few", /Fewer than three/], ["asking", /asking prices, not closed sales/],
    ["no_closings", /None of these comps is a closed sale/], ["far", /a median of 14 miles away/]]) {
    const line = say({ level: "low", reason, closedShare: 0, askShare: 0.6, distMed: 14 });
    assert.match(line, /^Low confidence /, reason);
    assert.match(line, words, reason);
    assert.match(line, /Get an appraisal before relying on it\.$/, reason);
  }
  assert.equal(say({ level: "bogus" }), null);
  // No figure in it is an accuracy claim.
  assert.doesNotMatch(fns + tags[0], /%|accura/i);
  // Wired: reset every render, hidden while a report assembles, drawn only
  // when the comps (not the building's own sale) lead.
  assert.match(html, /trustEl\.textContent = "";\n    drawConfidence\(null\);/);
  assert.match(html, /"ownerTrust", "ownerConfidence", "ownerTrustHowWrap"/);
  assert.match(html, /if \(!led && typeof VALUATION\.confidenceGrade === "function"\) \{\n        drawConfidence\(VALUATION\.confidenceGrade\(saleComps\.map\(\(x\) => x\.comp\), \{/);
  assert.match(html, /<p id="ownerConfidence" class="hidden text-xs text-ink-mute mt-2"><\/p>/);
});
