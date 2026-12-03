// ---------------------------------------------------------------------------
// The home page — what an anonymous visitor gets at `/` under ACCOUNT_WALL.
//
// Pure, like brokers-firms-page.js and faq-page.js: it takes its inputs
// and returns a string. No I/O, no requires, no clock reads. server.js owns
// the route, the SEO metadata and the shell.
//
// It renders a BODY, not a document — server.js dresses it in marketShell().
// Its <style> ships in the BODY rather than through marketShell's `head`,
// because the head is emitted BEFORE MARKET_CSS and a rule placed there loses
// on equal specificity (bulk-page.js carries its own style for the same
// reason). That is also what lets `main.wrap` be neutralised below: this page
// is bands, not a 1120px column.
//
// WHY THIS PAGE EXISTS (2026-09-01, design 3a). `/` and /how-it-works were ONE
// render — the same bytes, with /how-it-works canonicalizing to `/`. That page
// opened on the vault, which is a Pro feature, and closed with a nine-question
// FAQ. The new order is the owner's: what the company is, then the thing the
// product does, then proof it did it, then the firm pitch. The methodology
// stayed behind at /how-it-works, which is a page of its own again; the FAQ
// moved to /faq.
//
// FOUR RULES a future editor will otherwise break:
//
//   1. `.heroCta` IS LOAD-BEARING BEYOND LAYOUT. Three suites use its presence
//      to decide WHICH page answered a URL — it is how the account-wall tests
//      tell this page from index.html. It has wrapped an address form, then an
//      account CTA, and now the comp finder. Keep the class name whatever the
//      contents become.
//   2. COLOURS ARE TOKENS, NEVER THE DESIGN'S LITERAL HEXES. The design was
//      drawn in the light palette and its values ARE theme.js's light values
//      (#FBFBF9 --paper, #F5F4EF --wash, #D8D4C9 --edge, #E4E2DA --line,
//      #F0EFE9 --hair, #1A2433 --ink, #374253 --ink-body, #68707E --ink-3,
//      #B91C1C --red). A literal here is a page that does not follow the
//      reader into dark mode. The one exception is the CLOSING BAND, which
//      sits on --slab: that surface is dark in BOTH themes, so the ink ramp
//      runs backwards on it and its text is written literally, exactly as
//      MARKET_FOOTER's is.
//   3. THE SEARCH ROW HANDS OFF, IT DOES NOT SEARCH. The wall forces
//      GUEST_SEARCH_LIMIT to 0, so an anonymous POST to /api/comps is refused
//      by design. The address and the type are stashed in sessionStorage
//      (pendingLandingAddress.v1 / pendingLandingType.v1) and index.html picks
//      them up — the same handoff the market pages use. The
//      input carries NO name attribute on purpose: a named field would put a
//      street address on GET /?auth=signup.
//   4. THE SAMPLE REPORT IS ILLUSTRATIVE AND ITS ARITHMETIC HOLDS. Low, Likely
//      and High are what valuation.js's valueFromComps returns for these five
//      comps at 21,600 SF, the same call the real report makes: each comp's
//      $/SF restated at the subject's size (sizeRestateFactor, since
//      2026-11-15: a commercial building bigger than the subject counts a
//      little higher, a smaller one a little lower), weighted by its source
//      tier and age (compWeight), the WEIGHTED 15th and 85th percentile of
//      those figures for Low and High (the middle 70%; the quartiles until
//      2026-11-16) and the mean of the weighted 30th-70th for Likely (the
//      middle of the comps; the weighted median until 2026-12-03, which gave
//      this sample the same figures), then heroRound to the nearest $25,000. Not the plain median and not the cheapest and dearest comp,
//      which is what this rule claimed until 2026-10-07 while the page showed
//      figures the product would never have produced. Dated mid-month as
//      shown, no market trend, and the as-of date does not move the answer.
//      Each $/SF is a whole dollar, and that dollar times 21,600 SF, after
//      heroRound, is the figure beside it, so a visitor who checks finds it
//      holds, which is the entire pitch of the page it sits on. The comps were
//      SEARCHED for that property: change one and re-derive all three
//      figures. test/home-page.test.js runs the real function and fails the
//      build when they disagree. The subject is never one of its own comps.
//      Keep the "Illustrative" label.
// ---------------------------------------------------------------------------

// The property types the report actually supports, in the design's order.
// Mirrors index.html's hidden #propertyType options — the app is where the
// handoff lands, so a type offered here that it does not know would be
// silently dropped on arrival.
const HOME_TYPES = ["Industrial", "Office", "Retail", "Multifamily", "Land", "Residential"];

// One illustrative comp set and the range the product computes from it; see
// rule 4. The badge class is the source tier compWeight reads (v verified,
// p public record, li listing).
const SAMPLE_ADDRESS = "8780 White Oak Ave, Rancho Cucamonga, CA";
const SAMPLE_SIZE_SQFT = "21,600";
const SAMPLE_COMPS = [
  ["9020 Center Ave", "May 26", "21,400", "$233", "v", "Verified &middot; via Ridgeline CRE"],
  ["11215 4th St", "Mar 26", "18,750", "$225", "p", "Public record"],
  ["8933 Utica Ave", "Feb 26", "24,100", "$218", "li", "Listing"],
  ["10722 Arrow Route", "Dec 25", "19,900", "$214", "p", "Public record"],
  ["12190 6th St", "Nov 25", "26,300", "$204", "li", "Listing"],
];
// Likely, the weighted middle of the five, is $219 while their plain median
// is $218: the newer, better-sourced comps above it pull it up a dollar. Each comp
// counts at its $/SF restated to 21,600 SF (the 26,300 SF one at $212, not
// $204), which is why Low is not simply the fourth comp's figure. 4th St was
// $223 until the restatement shipped; $225 is what keeps every whole-dollar
// $/SF times the size landing on the total beside it.
const SAMPLE_RANGE = {
  low: { value: "$4,550,000", psf: "$211" },
  mid: { value: "$4,725,000", psf: "$219" },
  high: { value: "$5,000,000", psf: "$231" },
};

// The vault ledger under "For firms". Three rows, the first badged, because
// the badge is here to TEACH the chip a broker meets inside their own report;
// on all three rows it just restates the caption above it three times.
const VAULT_ROWS = [
  ["4130 E Airport Dr", "Mar 26", "19,400", "$218", true],
  ["2255 S Vineyard Ave", "Jan 26", "31,200", "$204", false],
  ["8710 Rochester Ave", "Sep 25", "44,600", "$186", false],
];

const HOME_CSS = `
/* marketShell puts this body inside <main class="wrap">, 1120px with its own
   vertical padding. This page is full-bleed bands that carry their own, so
   main is neutralised rather than fought with. */
main.wrap{max-width:none;padding:0}
/* Full-bleed background, content still in a column. box-shadow + clip-path
   rather than 100vw: 100vw includes the scrollbar and overflows the document
   by its width, which is a horizontal scrollbar on every page that has a
   vertical one. Same device as HOW_CSS's .band. */
.hmband{padding:72px 32px 56px}
.hmband.wash{background:var(--wash);box-shadow:0 0 0 100vmax var(--wash);clip-path:inset(0 -100vmax)}
.hmcol{max-width:900px;margin:0 auto}
/* The one eyebrow style, used identically on all three bands here. 15px with
   wide tracking (2026-09-23, Draft 1): the 18px it replaced shouted over the
   headings it introduces, while MARKET_CSS's 11.5px .kicker reads as a caption
   rather than as the line that opens a band. */
.hmeye{font-size:var(--text-lead);font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--red);line-height:1.35}
.hmh{font-weight:600;letter-spacing:-.005em;color:var(--ink);margin:0}

/* --- Band 0: intro ------------------------------------------------------ */
.hmintro{padding:72px 32px 64px;border-bottom:1px solid var(--line)}
.hmintro .hmcol{max-width:940px;display:flex;flex-direction:column;gap:36px}
.hmintro .hmeye{text-align:center}
.hmtwo{display:grid;grid-template-columns:1fr 1fr;gap:48px}
/* An ink rule over each half, so the two products read as a pair of columns
   rather than two loose paragraphs. */
.hmtwo>div{border-top:2px solid var(--ink);padding-top:22px}
.hmtwo h1,.hmtwo h2{font-weight:600;font-size:var(--text-display);line-height:1.15;
  letter-spacing:-.005em;color:var(--ink);margin:0 0 10px}
.hmtwo p{font-size:16.5px;line-height:1.65;color:var(--ink-body);margin:0}
/* The intro's own call to action. Until Draft 1 the first sign-up door was the
   comp finder, a full band further down. */
.hmctas{display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap}
/* The photo. aspect-ratio holds the 3:1 frame at every width, so the band
   cannot collapse while the image decodes and shove the page down. */
.hmphoto{position:relative;border:1px solid var(--edge);border-radius:var(--r-lg);overflow:hidden;
  aspect-ratio:3/1;background:var(--wash)}
.hmphoto img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center 62%;display:block}

/* --- Band 1: market comp finder ----------------------------------------- */
.hmfind{display:flex;flex-direction:column;align-items:center;gap:18px;text-align:center}
.hmfind h2{font-size:var(--text-display-lg);line-height:1.12;max-width:22ch}
.hmfind .hmsub{font-size:17px;line-height:1.6;color:var(--ink-body);margin:0;max-width:36em}
.heroCta{width:100%;max-width:720px;margin-top:8px}
/* One search bar rather than three loose controls (Draft 1): the field, the
   type and the button share a single bordered box, and the box carries the
   focus ring, so the borderless input can drop its own outline. */
.hmrow{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;padding:6px;
  border:1px solid var(--edge);border-radius:var(--r-lg);background:var(--card);box-shadow:0 1px 2px rgba(26,36,51,.05),0 16px 36px -20px rgba(26,36,51,.2)}
.hmrow:focus-within{border-color:var(--ink)}
[data-theme="dark"] .hmrow{box-shadow:var(--lift)}
/* 16px, not smaller: iOS Safari zooms the page when a field under that size
   takes focus, and this is the one field the page exists to get typed into. */
.hmrow input,.hmrow select{font-size:var(--text-input);padding:12px;border:0;background:transparent;color:var(--ink);
  font-family:inherit}
.hmrow input{flex:1;min-width:0;outline:none}
.hmrow input::placeholder{color:var(--ink-3)}
.hmrow select{padding:12px 14px;flex-shrink:0;border-left:1px solid var(--line);border-radius:0}
/* The placeholder option is greyed while it is the one selected, and only
   then — a chosen type is real text. Driven by a class the script toggles,
   because :has() on a select's own value is not something CSS can ask. */
.hmrow select.ph{color:var(--ink-3)}
.hmrow .btn{flex-shrink:0}
.hmfine{font-size:var(--text-small);color:var(--ink-3);margin:0}
.hmlegend{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:6px}
.hmlegend .badge{font-size:var(--text-label);padding:3px 9px;border-radius:var(--r-sm)}
/* Two badge variants MARKET_CSS does not carry (it has .v and .li, and its
   bare .badge already IS public record's neutral). Same tokens index.html's
   own chips use, so the page and the product agree. .bv is an OWNERSHIP
   statement, never provenance — it must never become .badge.v, which is a
   public claim the server awards when a named broker vouches. */
.badge.est{color:var(--est-text);background:var(--est-bg)}
/* News, the fifth source tier (Draft 1). The legend showed four, which the
   /faq answer already had to explain away; the report's own .rd-badge.n
   uses these tokens, so the page and the product agree. */
.badge.n{color:var(--ink-mute);background:var(--wash)}
.badge.bv{color:var(--bv-text);background:var(--bv-bg)}
/* Labels the search row needs for its two fields and the design does not
   draw: the placeholder is the visible label, and a placeholder is not one. */
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);
  white-space:nowrap;border:0}

/* --- Band 2: sample report ---------------------------------------------- */
.hmreport{padding:8px 32px 80px;display:flex;justify-content:center}
.hmcard{width:100%;max-width:900px;background:var(--card);border:1px solid var(--edge);border-radius:var(--r-lg);
  box-shadow:0 1px 2px rgba(26,36,51,.05),0 16px 36px -20px rgba(26,36,51,.2);overflow:hidden}
[data-theme="dark"] .hmcard{box-shadow:var(--lift)}
.hmcap{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:13px 24px;
  border-bottom:1px solid var(--hair);font-size:var(--text-tiny);font-weight:600;letter-spacing:.1em;
  text-transform:uppercase;color:var(--ink-3)}
.hmcap .ill{color:var(--ink-faint)}
.hmsubj{padding:24px 24px 18px}
.hmaddr{font-weight:600;font-size:var(--text-heading);color:var(--ink)}
.hmchips{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;font-size:var(--text-small);color:var(--ink-mute)}
.hmchips span{background:var(--wash);padding:3px 9px;border-radius:var(--r-sm)}
.hmlab{font-size:var(--text-tiny);font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-3)}
/* Classes rather than the inline styles these were, so the phone block can
   bring them in to the card's 16px gutter. */
.hmrlab{padding:0 22px 6px}
.hmdrvs{padding:22px}
.hmrange{margin:0 24px;border:1px solid var(--edge);border-radius:var(--r-md);display:grid;grid-template-columns:1fr 1fr 1fr}
.hmrcell{padding:20px;border-right:1px solid var(--hair);text-align:center}
.hmrcell:last-child{border-right:0}
.hmrcell.mid{background:var(--wash-2)}
.hmrcell.mid .hmlab{color:var(--red)}
.hmfig{font-weight:600;font-size:var(--text-figure);color:var(--ink);font-variant-numeric:tabular-nums;
  margin-top:8px}
.hmrcell.mid .hmfig{font-size:var(--text-hero)}
.hmpsf{font-size:var(--text-small);color:var(--ink-3);margin-top:4px}
.hmdrv{display:flex;gap:10px;font-size:var(--text-compact);line-height:1.55;color:var(--ink-body)}
.hmdrv .up{color:var(--green)}
.hmdrv .flat{color:var(--ink-3)}
/* The comp table scrolls rather than crushing its columns — five columns at
   375px would put "Ridgeline CRE" on four lines. */
.hmscroll{overflow-x:auto}
.hmtable{min-width:620px}
.hmtr{display:grid;grid-template-columns:2.2fr 1fr 1fr .8fr 1.8fr;padding:11px 24px;border-top:1px solid var(--hair);
  font-size:var(--text-compact);color:var(--ink-body);font-variant-numeric:tabular-nums;align-items:center}
.hmtr.head{padding:9px 24px;background:var(--wash);font-size:var(--text-tiny);font-weight:600;letter-spacing:.07em;
  text-transform:uppercase;color:var(--ink-3);border-top:0}
.hmtr.med{border-top:2px solid var(--ink);font-weight:600;color:var(--ink)}
/* The working, beside the middle figure it multiplies. "≈" and not "=": 219 x 21,600
   is 4,730,400 and the Likely figure is rounded to the nearest $25,000, and a
   visitor who does the sum should find the sign honest (rule 4). */
.hmtr .hmarith{font-weight:500;color:var(--ink-3)}
/* "Weighted middle of 5 sale comps" runs on into the empty Sold and SF cells
   rather than wrapping in the address column at phone width. */
.hmtr .hmmedlab{grid-column:span 3}
.hmfoot{background:var(--wash);border-top:1px solid var(--hair);padding:14px 24px;font-size:var(--text-small);
  line-height:1.55;color:var(--ink-mute)}

/* --- Band 3: for firms -------------------------------------------------- */
.hmfirms{border-top:1px solid var(--line);padding:80px 32px 88px}
.hmfirms .hmcol{display:flex;flex-direction:column;gap:36px}
.hmfhead{display:flex;flex-direction:column;gap:12px;align-items:center;text-align:center}
.hmfhead h2{font-size:36px;line-height:1.15;max-width:24ch}
.hmfhead p{font-size:var(--text-input);line-height:1.65;color:var(--ink-body);margin:0;max-width:60ch}
/* Hairline mesh: 1px gaps over the border colour, white cells on top. One
   grid rather than three bordered cards, so the rules between them are single
   hairlines instead of doubled borders. */
.hmmesh{display:grid;gap:1px;background:var(--edge);border:1px solid var(--edge);border-radius:var(--r-lg);overflow:hidden}
.hmmesh>div{background:var(--card)}
.hmsteps{grid-template-columns:1fr 1fr 1fr}
.hmsteps>div{padding:24px}
.hmstep{font-weight:600;font-size:var(--text-lead);color:var(--red);margin-bottom:8px}
.hmsteph{font-weight:600;font-size:21px;line-height:1.25;color:var(--ink);margin-bottom:8px}
.hmstepp{font-size:var(--text-compact);line-height:1.6;color:var(--ink-body)}
.hmvault{background:var(--card);border:1px solid var(--edge);border-radius:var(--r-lg);overflow:hidden;box-shadow:0 1px 2px rgba(26,36,51,.05),0 16px 36px -20px rgba(26,36,51,.2)}
[data-theme="dark"] .hmvault{box-shadow:var(--lift)}
.hmvault .hmcap{padding:12px 20px;letter-spacing:.08em}
.hmvtable{min-width:600px}
.hmvr{display:grid;grid-template-columns:2.4fr 1fr 1fr .9fr 1.5fr;padding:11px 20px;border-top:1px solid var(--hair);
  font-size:var(--text-compact);color:var(--ink-body);font-variant-numeric:tabular-nums;align-items:center}
.hmvr.head{padding:9px 20px;background:var(--wash);font-size:var(--text-tiny);font-weight:600;letter-spacing:.07em;
  text-transform:uppercase;color:var(--ink-3);border-top:0}
.hmvr .who{display:flex;gap:6px;align-items:center;white-space:nowrap}
.hmvr .shown{font-size:var(--text-label);color:var(--ink-3)}
.hmvfoot{background:var(--wash);border-top:1px solid var(--hair);padding:12px 20px;font-size:var(--text-small);
  line-height:1.55;color:var(--ink-mute)}
.hmmore h2{font-weight:600;font-size:var(--text-heading);color:var(--ink);margin:0 0 14px}
.hmtiles{grid-template-columns:repeat(3,1fr)}
.hmtiles>div{padding:20px}
.hmtlab{font-size:var(--text-tiny);font-weight:600;letter-spacing:.09em;text-transform:uppercase;color:var(--red);margin-bottom:6px}
.hmtp{font-size:var(--text-compact);line-height:1.6;color:var(--ink-body)}
.hmprice{display:flex;align-items:center;justify-content:space-between;gap:24px;border-top:1px solid var(--edge);
  padding-top:22px;font-size:var(--text-lead);line-height:1.6;color:var(--ink-body)}
.hmprice b{color:var(--ink);font-weight:600}
.hmprice a{font-size:var(--text-lead);font-weight:600;white-space:nowrap}

/* --- Closing band ------------------------------------------------------- */
/* --slab is dark in BOTH themes, so the ink ramp runs backwards on it and
   every colour below is written literally — the same rule MARKET_FOOTER and
   CN_LOGO_LIGHT follow, and the trap FOOTER_DARK_CSS exists for. */
.hmclose{background:var(--slab);box-shadow:0 0 0 100vmax var(--slab);clip-path:inset(0 -100vmax);
  padding:64px 32px;text-align:center}
/* Dark only, and not decoration: --wash and --slab are the SAME value in dark
   (#243044 both, theme.js), so this band and the For-firms band above it are
   one continuous charcoal there while in light they are #F5F4EF against
   #1A2433. Measured on the rendered page. A border rather than a token change
   because these two tokens are deliberately equal in dark — they lift for
   different reasons — and the ramp is Jacob's. --edge is #333E4F in dark, a
   step up from the fill, so it reads as a rule and not as a line. */
[data-theme="dark"] .hmclose{border-top:1px solid var(--edge)}
.hmclose h2{font-weight:600;font-size:var(--text-hero);color:#fff;margin:0 0 12px}
.hmclose p{font-size:var(--text-input);line-height:1.6;color:#B6C1CF;margin:0 auto 24px;max-width:46ch}
.hmbtns{display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap}
/* The band is dark in both themes, so its buttons take the dark theme's
   colours as literals: the brighter red, and an outline with no card. Size
   and shape are the shared large button's (.btn.lg). */
.hmclose .btn{background:#DC2626}
.hmclose .btn:hover{background:#B91C1C}
.hmclose .btn2{background:transparent;border-color:#3D4B5F;color:#D5DDE8}
.hmclose .btn2:hover{background:transparent;color:#fff;border-color:#5A6980}

/* --- Below ~900px the two- and three-column grids become one column (the
       feature tiles two), and the photo goes 16:9 so a 3:1 strip does not
       become a 60px sliver. ------------------------------------------------ */
@media (max-width:899.98px){
  .hmband,.hmintro,.hmfirms{padding-left:16px;padding-right:16px}
  .hmreport{padding-left:16px;padding-right:16px}
  .hmtwo,.hmsteps{grid-template-columns:1fr}
  .hmtiles{grid-template-columns:1fr 1fr}
  .hmphoto{aspect-ratio:16/9}
  .hmtwo h1,.hmtwo h2{font-size:30px}
  .hmfind h2{font-size:var(--text-hero)}
  .hmfhead h2{font-size:var(--text-figure)}
  .hmh,.hmclose h2{text-wrap:balance}
  /* The answer first: Likely across the top, Low and High side by side
     under it. Stacked one over another the three were a 420px tower on a
     phone, with the figure the page is about in the middle of it. Order
     only, so a screen reader still reads Low, Likely, High. */
  .hmrange{grid-template-columns:1fr 1fr}
  .hmrcell.mid{order:-1;grid-column:1 / -1;border-right:0;border-bottom:1px solid var(--hair)}
  .hmprice{flex-direction:column;align-items:flex-start;gap:12px}
}

/* --- Phones (2026-11-18, the owner: "Improve the landing page for Mobile").
       Under 660px the sample report's two tables lost their right-hand
       columns off the edge of the card: the $/SF and the source badge, the
       two things the page is selling, sat behind a sideways scroll nothing
       pointed to. Each row is now two lines (address and $/SF, then date,
       size and source), the buttons take the full width a thumb wants, and
       the bands carry less air above and below. Words the hidden column
       heads used to say ("Sold", "SF", "/SF") come back as generated text.
       660px rather than 640: the comp table is 620px wide plus the page's
       two 16px gutters, so at 640 it still scrolled by 14px. */
@media (max-width:659.98px){
  .hmintro{padding-top:40px;padding-bottom:44px}
  .hmintro .hmcol{gap:28px}
  .hmtwo{gap:28px}
  .hmtwo>div{padding-top:18px}
  .hmtwo h1,.hmtwo h2{font-size:var(--text-h1)}
  .hmtwo p{font-size:var(--text-input);line-height:1.6}
  /* Full width and one under the other, capped so a large phone held
     sideways does not get a 600px button. A flex column stretches its
     children, so the shared .btn is not restyled. */
  .hmctas,.hmbtns{flex-direction:column;align-items:stretch;width:100%;max-width:420px;margin-left:auto;margin-right:auto}
  .hmband{padding-top:48px;padding-bottom:40px}
  .hmfind{gap:14px}
  .hmfind .hmsub{font-size:var(--text-input)}
  .hmrow{flex-direction:column;align-items:stretch}
  .hmrow select{border-left:0;border-top:1px solid var(--line)}
  .hmrow .btn{width:100%;text-align:center}
  /* One badge per line either way at this width; left-aligned in a block
     that is itself centred, they read as a key rather than a ragged stack. */
  .hmlegend{display:grid;justify-content:center;justify-items:start}

  .hmreport{padding-bottom:56px}
  .hmcap{padding:12px 16px}
  .hmcapx{display:none}
  .hmsubj{padding:20px 16px 16px}
  .hmaddr{font-size:var(--text-subhead);line-height:1.3}
  .hmrlab{padding:0 16px 6px}
  .hmrange{margin:0 16px}
  .hmrcell{padding:16px 8px}
  .hmrcell .hmfig{font-size:var(--text-subhead)}
  .hmdrvs{padding:18px 16px}

  .hmscroll{overflow-x:visible}
  .hmtable,.hmvtable{min-width:0}
  .hmtr.head,.hmvr.head{display:none}
  /* Two lines per row. Flex rather than grid so a row that cannot fit its
     second line (the Verified badge names its broker) wraps the badge to a
     third, right-aligned, instead of running out of the card. The ::after
     is the line break: a zero-height item a full line wide. */
  .hmtr:not(.med):not(.head),.hmvr:not(.head){display:flex;flex-wrap:wrap;align-items:center;gap:2px 4px;padding:12px 16px}
  .hmtr:not(.med):not(.head)::after,.hmvr:not(.head)::after{content:"";order:3;flex-basis:100%}
  .hmtr:not(.med)>:nth-child(1),.hmvr>:nth-child(1){order:1;flex:1 1 0;min-width:0;margin-right:8px;font-weight:600;color:var(--ink)}
  .hmtr:not(.med)>:nth-child(4),.hmvr>:nth-child(4){order:2;font-weight:600;color:var(--ink)}
  .hmtr:not(.med)>:nth-child(2),.hmvr>:nth-child(2){order:4;font-size:var(--text-small);color:var(--ink-3)}
  .hmtr:not(.med)>:nth-child(3),.hmvr>:nth-child(3){order:5;font-size:var(--text-small);color:var(--ink-3)}
  .hmtr:not(.med)>:nth-child(5){order:6;margin-left:auto;padding-left:4px}
  .hmtr:not(.med)>:nth-child(2)::before{content:"Sold "}
  .hmvr>:nth-child(2)::before{content:"Closed "}
  .hmtr:not(.med)>:nth-child(3)::before,.hmvr>:nth-child(3)::before{content:"· "}
  .hmtr:not(.med)>:nth-child(3)::after,.hmvr>:nth-child(3)::after{content:" SF"}
  .hmtr>:nth-child(4)::after,.hmvr>:nth-child(4)::after,.hmtr.med>:nth-child(2)::after{content:"/SF";font-weight:400;color:var(--ink-3)}
  /* The median row: its label and $/SF on one line, the working under the
     figure it multiplies. */
  .hmtr.med{grid-template-columns:1fr auto;gap:2px 12px;padding:12px 16px}
  .hmtr.med .hmmedlab{grid-column:auto}
  .hmtr.med>:nth-child(2){text-align:right}
  .hmtr.med .hmarith{grid-column:1 / -1;text-align:right;font-size:var(--text-small)}
  .hmfoot{padding:14px 16px}

  .hmfirms{padding-top:56px;padding-bottom:60px}
  .hmfirms .hmcol{gap:28px}
  .hmsteps>div{padding:20px}
  .hmsteph{font-size:var(--text-subhead)}
  .hmvault .hmcap{padding:12px 16px}
  .hmvr .who{white-space:normal;flex-wrap:wrap}
  /* "$/SF, size, date only" repeated on every row, and without the column
     head above it it no longer says what it is answering. The footnote
     under the table says the same thing once. */
  .hmvr .shown{display:none}
  .hmvfoot{padding:12px 16px}
  .hmtiles{grid-template-columns:1fr}
  .hmtiles>div{padding:16px 20px}
  .hmprice a{display:inline-block;padding:8px 0}

  .hmclose{padding:48px 16px}
  .hmclose h2{font-size:var(--text-h1)}
}`;

/**
 * The body of `/`.
 *
 * @param {object} opts
 * @param {boolean} opts.signedIn  cookie presence — decides the CTA doors only.
 * @param {object} opts.pricing    server.js's PRICING — the seat and monthly
 *                                 figures are never typed here.
 * @param {string} opts.photo      URL of the intro band's photograph.
 * @param {string} opts.photoAlt   its alt text.
 * @param {function} opts.esc      server.js's escHtml.
 * @returns {string} HTML for marketShell's <main class="wrap">.
 */
function renderHomePageBody({ signedIn = false, pricing = {}, photo = "", photoAlt = "", esc = (s) => s } = {}) {
  // A member already has an account; sending them through a signup door is the
  // bug public-pages.test.js exists to catch on every other public page. The
  // search row is the exception — it goes to `/` for a member, which is the
  // app, and to the signup door for everyone else.
  const searchDest = signedIn ? "/" : "/?auth=signup";
  const minSeats = pricing.minSeats === 2 ? "two" : pricing.minSeats;

  const typeOptions = [`<option value="">Property type</option>`]
    .concat(HOME_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`)).join("");

  const legend = [
    ["v", "Verified &middot; a local broker vouched"],
    ["p", "Public record &middot; recorder / assessor"],
    ["li", "Listing &middot; active or closed"],
    ["n", "News &middot; an article or press release"],
    ["est", "Estimate &middot; provenance unclear"],
  ].map(([cls, label]) => `<span class="badge ${cls}">${label}</span>`).join("");

  const compRows = SAMPLE_COMPS.map(([addr, sold, sf, psf, cls, label]) =>
    `<div class="hmtr"><span>${esc(addr)}</span><span>${esc(sold)}</span><span>${esc(sf)}</span>` +
    `<span>${esc(psf)}</span><span><span class="badge ${cls}">${label}</span></span></div>`).join("");

  const drivers = [
    // A non-breaking hyphen (U+2011): at phone width "I-15" broke across two lines.
    ["up", "&#9650;", "Inland Empire vacancy tightening near the I‑15 corridor"],
    ["up", "&#9650;", "Sub-25K SF buildings trade at a premium: scarce supply"],
    // The MARK is interpolated raw, so it stays an entity; the range is
    // written out in words, which also keeps a dash out of the copy.
    ["flat", "&ndash;", "Rate environment holding cap rates near 5.9 to 6.4%"],
  ].map(([cls, mark, text]) =>
    `<div class="hmdrv"><span class="${cls}">${mark}</span><span>${esc(text)}</span></div>`).join("");

  const steps = [
    ["I. Upload", "Import the comps you already have",
     "Upload a CSV or Excel file from your own system, a PDF comp sheet, or a screenshot. Match " +
     "the columns once and your deals are imported."],
    ["II. Store", "Kept private to you",
     "Your closed deals appear in your own reports, labeled as yours, alongside public records " +
     "and verified submissions. No one else can see them."],
    ["III. Share", "Ask a colleague directly",
     "Message anyone at the firm from inside a report: request a comp on an address, answer with " +
     "one of your comps, and the thread stays attached to that property. Sharing is per comp, " +
     "off by default, and withdrawable."],
  ].map(([n, h, p]) =>
    `<div><div class="hmstep">${esc(n)}</div><div class="hmsteph">${esc(h)}</div>` +
    `<div class="hmstepp">${esc(p)}</div></div>`).join("");

  const vaultRows = VAULT_ROWS.map(([addr, closed, sf, psf, badged]) =>
    `<div class="hmvr"><span class="who">${esc(addr)}` +
    (badged ? ` <span class="badge bv">Your comp</span>` : "") + `</span>` +
    `<span>${esc(closed)}</span><span>${esc(sf)}</span><span>${esc(psf)}</span>` +
    `<span class="shown">$/SF, size, date only</span></div>`).join("");

  // Six tiles, every one of them a feature that ships today: the Explorer is
  // canExploreAddresses, the lookback is PRO_MAX_LOOKBACK_MONTHS, branding is
  // branding.js, Verified credit is the green badge a published comp earns,
  // Home's one map is home-map.js and the introductions are the BOV lead route.
  const tiles = [
    ["Address Explorer", "Set a pin and a radius, see every comp we hold around it, yours included."],
    ["Ten-year lookback", "Free reports look back three years. Pro widens the search to ten."],
    ["Your branding", "Reports go out under your firm’s name, with unlimited exports."],
    ["Verified credit", "Publish a comp and it carries your firm’s name on every report that uses it."],
    ["One map", "The firm’s buildings, your deals and what you own on one map, each saying who can see it."],
    ["Owner introductions", "When an owner in a market you watch asks for a BOV, we make the introduction by hand."],
  ].map(([lab, p]) =>
    `<div><div class="hmtlab">${esc(lab)}</div><div class="hmtp">${esc(p)}</div></div>`).join("");

  return (
    `<style>${HOME_CSS}</style>` +

    // --- Band 0: what the company is ---------------------------------------
    `<section class="hmband hmintro">` +
    `<div class="hmcol">` +
    `<div class="hmeye">Enterprise software for commercial real estate</div>` +
    `<div class="hmtwo">` +
    // Research first (2026-11-18, the owner: "Have research before data
    // storage"): it is the free door, and the comp finder below is its next
    // step. The first column carries the page's one <h1>.
    `<div><h1>Research</h1><p>A cited comp report on any commercial address in about a minute. ` +
    `Public records, listings and verified broker submissions, with the source disclosed on ` +
    `every line.</p></div>` +
    `<div><h2>Data storage</h2><p>Keep all of your firm’s closed deals in one private place. ` +
    `Upload them once and they appear in every report you run, labeled as yours.</p></div>` +
    `</div>` +
    // The first door on the page. A member already has an account, so theirs
    // goes to the workspace (public-pages.test.js's signup-door rule).
    `<div class="hmctas">` +
    (signedIn
      ? `<a class="btn lg" href="/desk">Go to Home</a>`
      : `<a class="btn lg" href="/?auth=signup">Create a free account</a>`) +
    `<a class="btn lg ghost" href="#sample">See a sample report</a>` +
    `</div>` +
    // width/height are the asset's own pixels: they give the browser the
    // aspect ratio before the bytes arrive, so nothing reflows around it.
    // loading is eager and fetchpriority high — this is the LCP image.
    `<div class="hmphoto"><img src="${esc(photo)}" alt="${esc(photoAlt)}" width="612" height="395" ` +
    `fetchpriority="high" decoding="async"></div>` +
    `</div></section>` +

    // --- Band 1: the thing the product does --------------------------------
    `<section class="hmband hmfind">` +
    `<div class="hmeye">Market comp finder</div>` +
    `<h2 class="hmh">Build a Comp Report</h2>` +
    `<p class="hmsub">Type any commercial address. We search live, pull the comparable sales ` +
    `behind it, and put a source on every line.</p>` +
    // See rule 1: the class is what three suites use to identify this page.
    `<div class="heroCta">` +
    `<form id="homeSearch" class="hmrow" action="${searchDest}" method="get">` +
    `<label class="sr-only" for="homeAddress">Address</label>` +
    `<input id="homeAddress" type="text" required autocomplete="street-address" placeholder="Enter an address">` +
    `<label class="sr-only" for="homeType">Property type</label>` +
    `<select id="homeType" class="ph">${typeOptions}</select>` +
    `<button class="btn lg" type="submit">Run a report</button>` +
    `</form></div>` +
    `<p class="hmfine">Free account &middot; about a minute &middot; an automated estimate, not an appraisal.</p>` +
    `<div class="hmlegend">${legend}</div>` +
    `</section>` +

    // --- Band 2: proof it did it -------------------------------------------
    `<section class="hmreport" id="sample"><div class="hmcard">` +
    // The city is dropped on a phone (.hmcapx): the address is the next line,
    // and with it the caption wrapped to two lines beside "Illustrative".
    `<div class="hmcap"><span>Sample report &middot; Industrial<span class="hmcapx"> &middot; Rancho Cucamonga, CA</span></span>` +
    `<span class="ill">Illustrative</span></div>` +
    `<div class="hmsubj">` +
    `<div class="hmaddr">${esc(SAMPLE_ADDRESS)}</div>` +
    `<div class="hmchips"><span>Industrial</span><span>${SAMPLE_SIZE_SQFT} SF &middot; public record</span>` +
    `<span>24-month lookback</span><span>5 comparables</span></div>` +
    `</div>` +
    `<div class="hmlab hmrlab">What this building is worth &middot; from 5 comparable sales</div>` +
    `<div class="hmrange">` +
    `<div class="hmrcell"><div class="hmlab">Low</div><div class="hmfig">${SAMPLE_RANGE.low.value}</div>` +
    `<div class="hmpsf">at ${SAMPLE_RANGE.low.psf}/SF</div></div>` +
    `<div class="hmrcell mid"><div class="hmlab">Likely</div><div class="hmfig">${SAMPLE_RANGE.mid.value}</div>` +
    `<div class="hmpsf">at ${SAMPLE_RANGE.mid.psf}/SF &middot; middle at your size</div></div>` +
    `<div class="hmrcell"><div class="hmlab">High</div><div class="hmfig">${SAMPLE_RANGE.high.value}</div>` +
    `<div class="hmpsf">at ${SAMPLE_RANGE.high.psf}/SF</div></div>` +
    `</div>` +
    `<div class="hmdrvs">` +
    `<div class="hmlab" style="margin-bottom:10px">What&#39;s driving prices here</div>` +
    `<div style="display:flex;flex-direction:column;gap:8px">${drivers}</div>` +
    `</div>` +
    `<div style="border-top:1px solid var(--edge)">` +
    `<div class="hmcap" style="border-bottom:0;padding-bottom:8px"><span>Comparable properties</span>` +
    `<span class="ill hmcapx">source badged per comp</span></div>` +
    `<div class="hmscroll"><div class="hmtable">` +
    `<div class="hmtr head"><span>Address</span><span>Sold</span><span>SF</span><span>$/SF</span><span>Source</span></div>` +
    compRows +
    `<div class="hmtr med"><span class="hmmedlab">Weighted middle of 5 sale comps</span>` +
    `<span>${SAMPLE_RANGE.mid.psf}</span><span class="hmarith">&times; ${SAMPLE_SIZE_SQFT} SF &asymp; ${SAMPLE_RANGE.mid.value}</span></div>` +
    `</div></div></div>` +
    `<div class="hmfoot">Each comp is restated at this building&#39;s size; newer, better-sourced ones weigh ` +
    `more; Low and High bound the weighted middle 70%. Your price and NOI never leave your browser.</div>` +
    `</div></section>` +

    // --- Band 3: the firm pitch --------------------------------------------
    `<section class="hmband wash hmfirms"><div class="hmcol">` +
    `<div class="hmfhead">` +
    `<div class="hmeye">For firms &middot; Pro version</div>` +
    `<h2 class="hmh">Your firm’s closed deals, included in every report.</h2>` +
    `<p>Brokerage and development firms rely on the deals they have closed. Upload them once ` +
    `and they are stored privately as your comps, which appear in your reports and are shared only when ` +
    `you choose.</p>` +
    `</div>` +
    `<div class="hmmesh hmsteps">${steps}</div>` +
    `<div class="hmvault">` +
    `<div class="hmcap"><span>Your comps &middot; 214 deals &middot; visible only to you</span>` +
    `<span class="ill">Illustrative</span></div>` +
    `<div class="hmscroll"><div class="hmvtable">` +
    `<div class="hmvr head"><span>Address</span><span>Closed</span><span>SF</span><span>$/SF</span>` +
    `<span>On a shared report</span></div>` +
    vaultRows +
    `</div></div>` +
    `<div class="hmvfoot">No address, no total price, no notes go out with a shared report, and your ` +
    `client’s value range still matches yours to the dollar.</div>` +
    `</div>` +
    `<div class="hmmore"><h2>Additional features offered</h2>` +
    `<div class="hmmesh hmtiles">${tiles}</div></div>` +
    // The figures come from PRICING, never typed here. This line, /pricing and
    // the FAQ's cost answer are three public statements of one number, and the
    // monthly figure has been caught stale twice.
    `<div class="hmprice"><div>Put the whole office on one plan: <b>$${pricing.firmSeat} a seat</b>, ` +
    `minimum ${minSeats}. Individual Pro is $${pricing.monthly} a month.</div>` +
    `<a href="/brokers-firms">For firms &rarr;</a></div>` +
    `</div></section>` +

    // --- Closing band, its own section, NOT inside For firms ---------------
    `<section class="hmclose">` +
    `<h2>Start with a free account.</h2>` +
    `<p>Full report on any property, no card. Pro adds a private place for your own comps, a ten-year lookback, exports ` +
    `and your branding.</p>` +
    `<div class="hmbtns">` +
    (signedIn
      ? `<a class="btn lg" href="/desk">Go to Home &rarr;</a>`
      : `<a class="btn lg" href="/?auth=signup">Create a free account &rarr;</a>` +
        `<a class="btn lg btn2" href="/?auth=signin">Sign in</a>`) +
    `</div></section>`
  );
}

// The form's handoff. Not a search: the wall forces GUEST_SEARCH_LIMIT to 0,
// so an anonymous POST to /api/comps is refused by design (rule 3). The typed
// address and the chosen type are stashed and index.html picks them up on the
// other side, which is the same route the market pages take. Both keys are test-pinned against index.html's reads, because a
// rename on one side alone just quietly stops carrying the visitor's typing.
//
// The type is written ONLY when one was chosen. The placeholder option has an
// empty value on purpose — "Property type" must never submit as Industrial,
// which is what a plain first option would have meant.
const HOME_SEARCH_JS = `<script>
(function(){
  var f=document.getElementById("homeSearch");
  if(!f)return;
  var sel=document.getElementById("homeType");
  if(sel)sel.addEventListener("change",function(){sel.classList.toggle("ph",!sel.value);});
  f.addEventListener("submit",function(e){
    e.preventDefault();
    var el=document.getElementById("homeAddress");
    var addr=((el&&el.value)||"").trim();
    if(!addr)return;
    try{
      sessionStorage.setItem("pendingLandingAddress.v1",addr);
      if(sel&&sel.value)sessionStorage.setItem("pendingLandingType.v1",sel.value);
      else sessionStorage.removeItem("pendingLandingType.v1");
    }catch(err){}
    location.href=f.getAttribute("action");
  });
})();
</script>`;

module.exports = {
  renderHomePageBody,
  HOME_CSS,
  HOME_SEARCH_JS,
  HOME_TYPES,
  SAMPLE_ADDRESS,
  SAMPLE_SIZE_SQFT,
  SAMPLE_COMPS,
  SAMPLE_RANGE,
};
