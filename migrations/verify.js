#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Does the live database actually have every table the code expects?
//
//   node migrations/verify.js
//
// Zero dependencies, READ-ONLY. It cannot create, alter or drop anything — it
// asks PostgREST for zero rows from each table and reports which ones answer
// 404. Running DDL still means the Supabase SQL editor; see README.md.
//
// WHY THIS EXISTS: this folder's whole cautionary tale is a migration that was
// written, committed, and never run. The ALTER in 004 shipped in code in July
// 2026 and sat unapplied for weeks while every corpus insert silently failed
// and the logs looked healthy. APPLIED.md is the written record of what was
// run; this is the way to check that the record is TRUE, in ten seconds,
// without pasting SQL into a web UI and reading the result by eye.
//
// It replaces the hand-run verification query APPLIED.md used to carry, so the
// list of expected tables lives in exactly one place: TABLES, below.
//
// Not part of CI, deliberately: CI holds no secrets (a fork PR could
// exfiltrate them), and this needs the service key. It is a local command, run
// before or after a deploy that changes the schema.
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");

// Every table the application expects to exist, with the migration that
// creates it. KEEP IN STEP WITH APPLIED.md — a new migration adds a line here.
const TABLES = [
  ["leads",               "000-baseline-hand-created.sql"],
  ["search_cache",        "000-baseline-hand-created.sql"],
  ["shared_reports",      "000-baseline-hand-created.sql"],
  ["analytics_events",    "000-baseline-hand-created.sql"],
  ["comp_submissions",    "000-baseline-hand-created.sql"],
  ["comp_corpus",         "001-comp-corpus.sql"],
  ["users",               "002-accounts.sql"],
  ["sessions",            "002-accounts.sql"],
  ["portfolio_items",     "002-accounts.sql"],
  ["watchlist_items",     "002-accounts.sql"],
  ["password_resets",     "002-accounts.sql"],
  ["broker_profiles",     "003-broker-network.sql"],
  ["dev_ideas",           "005-dev-ideas.sql"],
  ["devlog_overrides",    "006-devlog-overrides.sql"],
  ["contacts",            "007-contacts.sql"],
  ["subscriptions",       "008-pro-billing.sql"],
  ["branding_profiles",   "008-pro-billing.sql"],
  ["report_purchases",    "008-pro-billing.sql"],
  ["export_usage",        "008-pro-billing.sql"],
  ["stripe_events",       "008-pro-billing.sql"],
  ["subject_sizes",       "009-subject-sizes.sql"],
  ["market_pages",        "010-market-pages.sql"],
  ["guest_search_quota",  "011-guest-search-quota.sql"],
  ["broker_uploads",      "013-broker-vault.sql"],
  ["broker_comps",        "013-broker-vault.sql"],
  ["broker_coverage",     "015-broker-lead-inbox.sql"],
  ["lead_intro_requests", "015-broker-lead-inbox.sql"],
  ["broker_properties",   "016-broker-comps-star.sql"],
  ["report_viewers",      "018-report-sharing.sql"],
  ["broker_bovs",         "019-broker-bovs.sql"],
  ["broker_csv_mappings", "021-broker-csv-mappings.sql"],
  ["hubs",                "024-messaging-hub.sql"],
  ["hub_participants",    "024-messaging-hub.sql"],
  ["hub_items",           "024-messaging-hub.sql"],
  ["hub_messages",        "024-messaging-hub.sql"],
  ["user_avatars",        "027-account-avatar.sql"],
  ["orgs",                "030-enterprise-orgs.sql"],
  ["org_members",         "030-enterprise-orgs.sql"],
  ["org_comps",           "032-org-shared-comps.sql"],
  ["org_subscriptions",   "033-org-billing.sql"],
  ["bulk_jobs",           "036-bulk-valuations.sql"],
  ["bulk_job_items",      "036-bulk-valuations.sql"],
  ["org_contacts",        "039-org-contacts.sql"],
  ["hub_notify",          "040-hub-note-emails.sql"],
  ["hub_email_prefs",     "040-hub-note-emails.sql"],
  ["org_branding",        "041-org-branding.sql"],
  ["recent_searches",      "043-recent-searches.sql"],
  ["msg_threads",         "044-firm-messaging.sql"],
  ["msg_thread_members",  "044-firm-messaging.sql"],
  ["msg_messages",        "044-firm-messaging.sql"],
  ["msg_comps",           "044-firm-messaging.sql"],
  ["org_buildings",       "046-org-buildings.sql"],
  ["org_building_notes",  "047-org-building-notes.sql"],
  ["org_leases",          "048-org-leases.sql"],
  ["msg_comp_saves",      "044-firm-messaging.sql"],
  ["macro_readings",      "045-macro-readings.sql"],
  ["permit_filings",      "052-permit-filings.sql"],
  ["permit_filing_events", "052-permit-filings.sql"],
  ["trial_notices",       "053-trial-notices.sql"],
  ["permit_watches",      "054-permit-watches.sql"],
  ["permit_watch_events", "054-permit-watches.sql"],
  ["permit_watch_mutes",  "055-permit-watch-firm.sql"],
  ["permit_alerts",       "057-permit-alerts.sql"],
  ["user_sites",          "060-user-sites.sql"],
  ["bov_requests",        "065-bov-desk.sql"],
  ["bov_matches",         "065-bov-desk.sql"],
  ["user_contacts",       "066-contacts-and-owner-lookups.sql"],
  ["owner_lookups",       "066-contacts-and-owner-lookups.sql"],
  ["broker_bov_docs",     "067-broker-bov-docs.sql"],
  ["mcp_clients",         "068-mcp-connector.sql"],
  ["mcp_grants",          "068-mcp-connector.sql"],
  ["mcp_codes",           "068-mcp-connector.sql"],
  ["mcp_tokens",          "068-mcp-connector.sql"],
  ["mcp_calls",           "068-mcp-connector.sql"],
];

// Migrations that ALTER an existing table are the dangerous ones, and a
// table-existence check cannot see them at all: `comp_corpus` existed
// throughout the 004 outage — ten COLUMNS were missing, every insert 400'd,
// and the table check would have reported everything fine.
//
// PostgREST answers a select for an unknown column with 400/PGRST204, which is
// the same signal the app itself trips over, so this asks the same question the
// broken code would.
const COLUMNS = [
  ["comp_submissions",  ["cited_count"],                        "003-broker-network.sql"],
  ["comp_corpus",       ["building_class", "floor_plate", "center_type", "anchor_tenant",
                         "units", "price_per_unit", "lot_acres", "price_per_acre",
                         "zoning", "beds_baths"],               "004-comp-corpus-per-type-columns.sql"],
  // Named here for the same reason as 004's ten: harvest and corpus retrieval
  // both name every per-type column, so a missing one silently freezes the
  // corpus rather than raising anything.
  ["comp_corpus",       ["condition"],                          "028-comp-condition.sql"],
  ["comp_corpus",       ["construction"],                       "064-comp-construction.sql"],
  ["users",             ["stripe_customer_id"],                 "008-pro-billing.sql"],
  ["analytics_events",  ["duration_ms", "searches", "out_tokens", "rescue"],
                                                                "012-search-timings.sql"],
  // 013's own columns, so a partially-applied file is caught too — the vault's
  // dedupe_key and published flag are load-bearing and easy to drop by hand.
  ["broker_comps",      ["dedupe_key", "market", "published", "deal_date", "price_per_sqft"],
                                                                "013-broker-vault.sql"],
  // Without this column unpublish cannot reliably find the public copy, and a
  // comp the broker believes they retracted keeps being offered to reports.
  ["broker_comps",      ["published_submission_id"],             "014-vault-publish-link.sql"],
  // 016 links each comp to its building. Without it linkVaultProperties()
  // logs and gives up on every upload — which it is designed to survive, so
  // nothing looks broken and the dimension just stays empty. Exactly the
  // silent-failure shape 004 taught this folder to check for.
  ["broker_comps",      ["property_id"],                         "016-broker-comps-star.sql"],
  // 029 is the lease half of the vault, and its shape is the WRITE-path kind
  // this list exists for: normalizeRow puts all four keys on the row server.js
  // inserts wholesale, so a missing one makes PostgREST 400 the insert and
  // refuse the broker's ENTIRE spreadsheet, lease rows and sale rows alike.
  // Louder than the silent failures above, but still worth naming here — this
  // file is how "the owner said they ran it" becomes a fact.
  ["broker_comps",      ["rent_psf", "rent_basis", "lease_type", "rent_psf_yr"],
                                                                "029-vault-lease-rent.sql"],
  // 034 gates publishing on a license number. Its absence is the silent kind:
  // canPublishAs reads the column off the profile row, PostgREST 400s the
  // whole SELECT when a listed column does not exist, so findBrokerProfile
  // returns nothing and EVERY broker is told to add a credit name they can
  // see on their own screen.
  ["broker_profiles",   ["license_number"],                     "034-broker-license.sql"],
  // 043's absence is SOFT, unlike most here: a bulk run still values every
  // address and still writes its rows, it just cannot record where each
  // report was filed, so the run table shows plain text instead of links.
  // Named so the tool can say which file to run rather than leaving somebody
  // hunting for why the addresses stopped opening.
  ["bulk_job_items",    ["recent_item_id"],                     "043-recent-searches.sql"],
  // 035's absence is LOUD but total: listPortfolio names verified_key in its
  // SELECT and sbRequest throws on PostgREST's 400, so the whole desk read —
  // and every portfolio save — fails until it runs. Named here so the tool
  // says which file to run instead of the desk saying "Couldn't load".
  ["portfolio_items",   ["verified_key"],                       "035-portfolio-verified-key.sql"],
  // 038 is the 004 write-path shape on the vault: normalizeRow emits every
  // field it knows, null included, so an upload, a cell edit and a hand-added
  // comp all POST payloads naming lease_expiry — and PostgREST 400s an insert
  // naming an unknown column, refusing the broker's ENTIRE spreadsheet.
  ["broker_comps",      ["lease_expiry", "option_notice_date", "renewal_notified_at"],
                                                                "038-lease-renewal-watch.sql"],
  ["shared_reports",    ["shared_by_name"],                     "038-lease-renewal-watch.sql"],
  // 039's table check above proves org_contacts exists; email is also worth
  // naming because the import's upsert conflicts on (org_id, email) and a
  // partially-applied file would 400 every import while reads look fine.
  ["org_contacts",      ["email", "notes"],                     "039-org-contacts.sql"],
  // 046 adds the building entity and a nullable building_id on org_contacts.
  // The table check proves org_buildings exists; verified_key and lat are
  // named because a half-applied file would let the add route write rows the
  // desk can never match to a portfolio property, with reads looking fine.
  ["org_buildings",     ["verified_key", "lat", "lng"],         "046-org-buildings.sql"],
  ["org_contacts",      ["building_id"],                        "046-org-buildings.sql"],
  // 066's absence is SOFT: server.js probes for these three before naming
  // them, so the firm's list keeps working with its four old fields and only
  // the phone number, a member's own list and owner lookup wait. Named so the
  // tool says which file to run when a broker asks where the phone box went.
  ["org_contacts",      ["phone", "source", "source_url"],      "066-contacts-and-owner-lookups.sql"],
  ["org_building_notes", ["building_id", "body"],                "047-org-building-notes.sql"],
  // 048: option_notice_date is the column the critical-dates strip keys on,
  // rent_basis the one 029's rule stands on, renewal_notified_at the one that
  // ships unwritten so mail can be wired later without a migration.
  ["org_leases",        ["option_notice_date", "rent_basis", "renewal_notified_at"], "048-org-leases.sql"],
  // 049: getCsvMapping names signature in its SELECT on every inspect. Its
  // absence is silent (both halves swallow their errors), so the mapper just
  // stops remembering anything — which nobody reports. Named so the tool says.
  ["broker_csv_mappings", ["signature"],                        "049-broker-csv-mappings-signature.sql"],
  // 050: attachPropertyCoords names facts in its SELECT on every vault read
  // and report blend. Its absence is silent (the stitch never throws), so
  // coordinates AND facts would just stop reaching comps. Named so the tool
  // says.
  ["broker_properties",   ["facts"],                            "050-broker-property-facts.sql"],
  // 051: the bulk insert names tx_focus / subject only for a non-default
  // run, so their absence is a 400 on exactly the runs that use the new
  // options and silence on every other. Named so the tool says.
  ["bulk_jobs",           ["tx_focus"],                         "051-bulk-job-options.sql"],
  ["bulk_job_items",      ["subject"],                          "051-bulk-job-options.sql"],
  // 017 puts the building's location on the dimension so a private comp can be
  // mapped without its address being geocoded. Same silent shape as the rest
  // of this list: the coordinate PATCH is inside linkVaultProperties(), which
  // swallows its own errors by design, so a missing column means every upload
  // looks perfectly healthy and no building is ever located.
  ["broker_properties", ["lat", "lng", "geo_source", "geocoded_at"],
                                                                "017-broker-property-coordinates.sql"],
  // 018 makes a share ownable and revocable. Without these columns every
  // sharing route 400s at PostgREST, and getShareRecord's DB-configured read
  // rethrows rather than falling back to the file store — so GET
  // /api/shared answers 503 for EVERY share, including every legacy public
  // link already mailed out before this feature existed. It does NOT fall
  // back to treating a permissioned share as a public one; there is total
  // unavailability instead, and there are no permissioned shares yet to
  // mistreat in that window. Corrected 2026-08-06 review (item 3) after the
  // original wording here described a downgrade that cannot happen.
  ["shared_reports",    ["user_id", "visibility", "include_private", "revoked_at"],
                                                                "018-report-sharing.sql"],
  // 015 alters two existing tables; a table check cannot see either change.
  // A missing broker_profiles.user_id silently re-orphans profiles on email
  // change; a missing leads.size_sqft 400s every sized lead insert into the
  // ephemeral file fallback (the 004 failure shape, on PII this time).
  ["broker_profiles",   ["user_id"],                            "015-broker-lead-inbox.sql"],
  ["leads",             ["size_sqft", "id"],                    "015-broker-lead-inbox.sql"],
  // 022 and 023 hang per-account grants off `users`. Neither was checked here
  // until 2026-08-12, and they are the sharpest case in this list: both are
  // read through getSessionUser's narrowed object, so a missing column reads
  // as undefined, then false, all the way to the entitlement. The feature is
  // simply OFF for everyone it was granted to, every request succeeds, and no
  // log line is written. 023 shipped with that exact failure for a day — the
  // column was migrated and the grant set, and the vault still refused,
  // because the flag never reached computeEntitlements. Checking the column
  // here is what turns "the migration was run" from a claim into a fact.
  ["users",             ["pro_tester"],                         "022-tester-passkey.sql"],
  ["users",             ["vault_beta"],                         "023-vault-beta.sql"],
  // 024's load-bearing columns. token_hash and removed_at are the hub's
  // entire access story (one hashed token per participant, and the removal
  // that beats ownership), and hub_items.snapshot is what makes a sent comp a
  // record of what was disclosed rather than a live join into the vault.
  // Missing either is not a degraded hub, it is a 400 on every read — which
  // is the intended loud failure, but only if someone can see it named here.
  ["hub_participants",  ["token_hash", "removed_at", "role"],    "024-messaging-hub.sql"],
  // 063 is probed (hubNamesReady), so its absence only means no names.
  ["hub_participants",  ["name"],                                "063-hub-guest-names.sql"],
  ["hub_items",         ["snapshot", "private", "source_ref"],   "024-messaging-hub.sql"],
  // 026 is the one migration in this list whose absence breaks the WRITE
  // path rather than a read: logEvent inserts these two columns, and
  // PostgREST 400s an insert naming a column that does not exist, so every
  // analytics event diverts to the ephemeral file fallback and the dashboard
  // silently flattens. Checking it here is cheaper than noticing the graph.
  ["analytics_events",  ["visitor_id", "user_id", "plan"],      "026-analytics-visitor.sql"],
  // 025's absence is caught by the digest route's own 503, but only after
  // somebody triggers it. Checking here says so before the first send rather
  // than during it.
  ["watchlist_items",   ["last_digest_at"],                     "025-watchlist-digest.sql"],
  ["users",             ["digest_optout"],                      "025-watchlist-digest.sql"],
  // 027 keeps the photo bytes off `users` so getSessionUser's SELECT * never
  // pulls them. A missing table makes PUT fail (loud); a missing avatar_rev
  // reads as undefined → "" and every visitor is simply without a photo
  // (quiet). Checking both here is what turns "the migration was run" from
  // a report into a fact — same standing as 025/026 until a machine holding
  // the service key actually runs this.
  ["users",             ["avatar_rev"],                         "027-account-avatar.sql"],
  // 028 is 018's hazard again, and worse: getShareRecord SELECTs org_id by
  // name on EVERY share read, so without this column PostgREST 400s and the
  // deliberately fail-closed catch turns every legacy public link — including
  // ones already mailed to property owners with no account — into a 503. The
  // membership columns only cost the new feature; this one costs the old one.
  ["shared_reports",    ["org_id"],                             "030-enterprise-orgs.sql"],
  ["org_members",       ["joined_at", "removed_at", "role"],    "030-enterprise-orgs.sql"],
  // 029 is the member's half of the firm's auto-share default. Its absence is
  // quiet rather than fatal — every member reads as "has not chosen" and
  // follows the firm — which is exactly why it is named here: a member who
  // said NO would silently start following the firm again.
  ["org_members",       ["auto_share"],                         "031-org-auto-share.sql"],
  // 036 is 030's hazard rather than 031's: orgsByIds() and findOrg() name
  // `kind` in their SELECTs, so its absence 400s every firm surface at once
  // instead of degrading one setting. Named here because that failure looks
  // like the firm feature being broken, not like a migration being unrun.
  ["orgs",              ["kind"],                               "036-org-shop-kind.sql"],
  // Both columns of the one-nudge rule. Their absence would not break posting
  // a note (every hub_notify read is wrapped and degrades to "mail them"), but
  // it WOULD turn one email per absence into one per note, which is the
  // failure most likely to make somebody switch the feature off for good.
  ["hub_notify",        ["seen_at", "notified_at"],             "040-hub-note-emails.sql"],
  ["hub_email_prefs",   ["notify"],                             "040-hub-note-emails.sql"],
  // The sweep's dedupe read and the building-sheet join both name these; a
  // partially applied 052 would 400 every sweep into an error line.
  ["permit_filings",    ["street_key", "market", "status", "last_seen_at"], "052-permit-filings.sql"],
  // The two ledgers (054): a missing passed_steps re-announces every step, a
  // missing emailed_at mails the same notice on every sweep.
  ["permit_watches",    ["passed_steps", "notify_steps", "last_checked_at"], "054-permit-watches.sql"],
  ["permit_watch_events", ["email_due", "emailed_at", "seen_at", "app"],     "054-permit-watches.sql"],
  // A missing org_id leaves the firm switch answering "unavailable" and every
  // firm permit reaching its owner alone.
  ["permit_watches",    ["org_id"],                                  "055-permit-watch-firm.sql"],
  ["permit_alerts",     ["notified_through", "last_emailed_at", "notify_email"], "057-permit-alerts.sql"],
  ["permit_filings",    ["lat", "lng", "geo_source"],                "058-permit-areas.sql"],
  ["permit_alerts",     ["area_address", "area_lat", "area_lng", "area_miles"], "058-permit-areas.sql"],
  // The profile card's title. Its absence degrades (the roster retries the
  // read without it) but every title save answers "couldn't save".
  ["users",             ["title"],                                   "056-user-title.sql"],
  // A missing nickname 400s the caller's own membership read, so the whole
  // Messages list answers "Couldn't load your messages" (deploy order HARD).
  ["msg_thread_members", ["nickname"],                               "059-chat-names.sql"],
  ["hub_notify",        ["nickname", "hidden_at"],                   "059-chat-names.sql"],
  // Every column the /api/sites select names: one missing and the Sites tab
  // answers "Couldn't load your sites" for everybody.
  ["user_sites",        ["stage", "stage_dates", "dates", "portfolio_item_id", "asking_price",
                         "earnest_money", "seller", "acres", "zoning", "market", "updated_at"], "060-user-sites.sql"],
  ["user_sites",        ["org_id", "estimate", "lat", "lng", "geo_source"],  "061-user-sites-firm.sql"],
  // Whether an account has proven it owns its address. Missing, the code
  // treats the check as not on (email-verify.js rule 5): nothing fails and
  // nothing is protected, so this row is the only thing that says so.
  ["users",             ["email_verified_at"],                  "062-email-verified.sql"],
];

// What this tool deliberately CANNOT see: 037-org-shop-kind-tenant-rep.sql
// only widens the orgs_kind_check CHECK constraint, and PostgREST exposes no
// read-only way to inspect a constraint — proving it would mean inserting a
// 'tenant_rep' row, and this script's whole contract is that it writes
// nothing. Its APPLIED.md row stands on the in-session verification recorded
// there (pg_get_constraintdef, zero rows, 2026-08-21). A future
// constraint-only migration inherits the same limit; say so in its row.

// Same tiny .env reader server.js uses, so this works the same way locally.
function loadEnv() {
  const file = path.join(__dirname, "..", ".env");
  const out = { ...process.env };
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq < 1) continue;
      const k = t.slice(0, eq).trim();
      if (!out[k]) out[k] = t.slice(eq + 1).trim();
    }
  } catch (_) { /* no .env is fine if the vars are already exported */ }
  return out;
}

// This script sets `process.exitCode` and RETURNS rather than calling
// process.exit(), which is not a style preference. process.exit() tears the
// process down while the fetch calls above still hold open sockets, and on
// Windows that crashes with 0xC0000409 (STATUS_STACK_BUFFER_OVERRUN) instead
// of reporting anything: measured at 13 of 16 concurrent runs, 0 of 16 once
// the exit became natural. A crash is a non-zero exit like a missing table
// is, so the failure would read as "the schema is wrong" while the output
// saying WHICH migration to run is exactly what got lost. It also guarantees
// stdout is flushed, which matters because the way this tool's result becomes
// evidence in APPLIED.md is somebody redirecting it to a file.
async function main() {
  const env = loadEnv();
  const url = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = String(env.SUPABASE_SERVICE_KEY || "");
  if (!url || !key) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_KEY are required (put them in .env).");
    process.exitCode = 2;
    return;
  }
  // Never print the key, and print only enough of the host to prove which
  // project was checked — this output gets pasted into chats and issues.
  const columnChecks = COLUMNS.reduce((n, c) => n + c[1].length, 0);
  console.log(`Checking ${url.replace(/^https?:\/\//, "").slice(0, 12)}… — ` +
    `${TABLES.length} tables, ${columnChecks} columns\n`);

  const missing = [];
  const failed = [];
  const present = new Set();

  const ask = async (query) => {
    const r = await fetch(`${url}/rest/v1/${query}`, {
      headers: { apikey: key, authorization: `Bearer ${key}` },
    });
    return { ok: r.ok, status: r.status, body: r.ok ? "" : await r.text() };
  };

  for (const [table, migration] of TABLES) {
    try {
      const r = await ask(`${table}?select=*&limit=0`);
      if (r.ok) { present.add(table); continue; }
      // PGRST205 is specifically "table not found in the schema cache".
      if (r.status === 404 || /PGRST205/.test(r.body)) missing.push([`${table}`, migration]);
      else failed.push([table, `${r.status} ${r.body.slice(0, 80)}`]);
    } catch (err) {
      failed.push([table, err.message.slice(0, 80)]);
    }
  }

  for (const [table, cols, migration] of COLUMNS) {
    // A missing table is already reported; asking about its columns would just
    // repeat the same failure in a more confusing way.
    if (!present.has(table)) continue;
    for (const col of cols) {
      try {
        const r = await ask(`${table}?select=${encodeURIComponent(col)}&limit=0`);
        if (r.ok) continue;
        if (r.status === 400 || /PGRST204|does not exist/i.test(r.body)) {
          missing.push([`${table}.${col}`, migration]);
        } else {
          failed.push([`${table}.${col}`, `${r.status} ${r.body.slice(0, 80)}`]);
        }
      } catch (err) {
        failed.push([`${table}.${col}`, err.message.slice(0, 80)]);
      }
    }
  }

  if (failed.length) {
    console.log("Could not check (network or permissions, NOT proof of absence):");
    for (const [t, why] of failed) console.log(`  ?  ${t.padEnd(20)} ${why}`);
    console.log("");
  }

  if (!missing.length && !failed.length) {
    console.log("Everything present — the live schema matches the code.");
    return; // exit code stays 0
  }
  if (missing.length) {
    console.log("MISSING from the live database:");
    const byMigration = new Map();
    for (const [t, m] of missing) {
      if (!byMigration.has(m)) byMigration.set(m, []);
      byMigration.get(m).push(t);
    }
    for (const [m, ts] of byMigration) {
      console.log(`\n  ${m}  has not been run`);
      for (const t of ts) console.log(`     - ${t}`);
    }
    console.log(`\nRun the file(s) above in the Supabase SQL editor, then re-run this.`);
    console.log(`Until then, anything reading those tables fails.`);
  }
  // Non-zero for a failed CHECK too, not only for a missing object: being
  // unable to verify is not the same as having verified.
  process.exitCode = 1;
}

// Exported so test/migrations.test.js can hold TABLES against the migration
// files themselves (every `create table` must have a row here). Requiring
// this module runs nothing — desktop.js's require.main guard.
module.exports = { TABLES, COLUMNS };

if (require.main === module) {
  main().catch((err) => {
    console.error("verify failed:", err.message);
    process.exitCode = 2;
  });
}
