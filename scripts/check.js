#!/usr/bin/env node
// The quick checks: is anything obviously broken, in about five seconds?
//
//   npm run check                   every step below
//   node scripts/check.js syntax    one step (CI runs syntax and devlog this way)
//   node scripts/check.js devlog migrations
//
// WHY THIS EXISTS. Until 2026-11-29 two of CI's four checks could not be run
// anywhere but CI. The syntax check was a hand-kept list of eight files in
// ci.yml (of about 400), and the devlog check was a `node -e` one-liner inside
// the workflow, so the only way to learn that a devlog entry had been saved as
// Windows-1252 was to push and wait for a red X. testing.md said "the four
// checks can also be run locally in about two seconds" and there was no
// command that did it. This is that command, and CI calls it for the two
// steps it replaced, so the local answer and CI's cannot drift apart.
//
// THE STEPS
//   syntax  Every JavaScript file git knows about (tracked, plus new files not
//           yet added) is compiled, not run. A file that fails is checked again
//           with the real `node --check`, whose message is the one printed.
//           server.js always gets the real `node --check` as well: it is the
//           deploy gate (`prestart`), so it is checked the way Render checks it.
//   devlog  devlog.json is UTF-8 without a BOM, parses as an array, holds no
//           mojibake (CI's exact pattern), and every entry has a date and title.
//   migrations
//           Every file in migrations/ has a row in migrations/APPLIED.md, and
//           every row names a real file. Then it SAYS which migrations that
//           log does not show as run on production. That part is a reminder,
//           never a failure: a pending migration is the owner's to run, and
//           it must not turn every push red in the meantime.
//   smokeserver.js boots with no keys and no database and answers /healthz,
//           the page a stranger lands on, and the app for a session cookie.
//
// WHAT IT IS NOT. It is not the test suite: `npm test` is the verdict on
// behaviour, and `npm run test:changed` is the quick loop for it. And the
// smoke here is not CI's: CI boots with NOTHING set, where this one boots
// through test/helpers/boot.js, which BLANKS the keys instead. That is on
// purpose. A developer's .env holds real keys and server.js's loader fills in
// anything undefined, so a truly bare boot is impossible on a machine that has
// one; blanking is what keeps this from starting a server pointed at
// production. CI keeps its own bare boot for the one thing only it can prove.
//
// Zero dependencies. Requiring this file starts nothing.
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const Module = require("module");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");

// ---- syntax ---------------------------------------------------------------

// Directories whose .js files are not ours to check even when git lists them.
// (Nothing is vendored today; node_modules is here for a checkout that has one
// and no git to ask.)
const SKIP_DIRS = new Set(["node_modules", ".git"]);

// Compile a CommonJS source the way Node does before running it: strip a
// shebang, wrap it in the module function, parse. Returns "" when it compiles
// and the error's message when it does not. Nothing is executed.
function compileError(source, filename) {
  const body = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const noShebang = body.startsWith("#!") ? "//" + body.slice(2) : body;
  try {
    new vm.Script(Module.wrap(noShebang), { filename });
    return "";
  } catch (err) {
    return String((err && err.message) || err);
  }
}

// Every .js file under `root` that git tracks or would add. Falls back to
// walking the folder when git cannot answer (a tarball, a broken checkout).
function jsFiles(root) {
  const git = (args) => spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const tracked = git(["ls-files", "-z", "--", "*.js"]);
  if (tracked.status === 0) {
    const untracked = git(["ls-files", "-z", "--others", "--exclude-standard", "--", "*.js"]);
    const names = (tracked.stdout + (untracked.status === 0 ? untracked.stdout : ""))
      .split("\0").filter(Boolean);
    // A file deleted in the working tree is still listed until it is staged.
    return [...new Set(names)].filter((f) => fs.existsSync(path.join(root, f))).sort();
  }
  const out = [];
  (function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), rel ? rel + "/" + entry.name : entry.name);
      } else if (entry.name.endsWith(".js")) {
        out.push(rel ? rel + "/" + entry.name : entry.name);
      }
    }
  })(root, "");
  return out.sort();
}

function nodeCheck(root, file) {
  const r = spawnSync(process.execPath, ["--check", file], { cwd: root, encoding: "utf8" });
  return { ok: r.status === 0, output: ((r.stderr || "") + (r.stdout || "")).trim() };
}

function checkSyntax(root = ROOT) {
  const files = jsFiles(root);
  const problems = [];
  for (const file of files) {
    const quick = compileError(fs.readFileSync(path.join(root, file), "utf8"), file);
    if (!quick) continue;
    // The in-process compile assumes CommonJS. Node itself is the authority
    // (it also understands a file that is an ES module), so a failure here is
    // only a failure if `node --check` agrees, and its words are what we show.
    const real = nodeCheck(root, file);
    if (!real.ok) problems.push(`${file}\n${real.output || quick}`);
  }
  if (files.includes("server.js")) {
    const gate = nodeCheck(root, "server.js");
    if (!gate.ok && !problems.some((p) => p.startsWith("server.js\n"))) {
      problems.push(`server.js\n${gate.output}`);
    }
  }
  return { ok: problems.length === 0, detail: `${files.length} files`, problems };
}

// ---- devlog ---------------------------------------------------------------

// What UTF-8 looks like after being saved as Windows-1252 and read back. The
// pattern is CI's, kept identical on purpose (the housekeeping skill tests for
// the same three): plain non-ASCII is normal and correct in this file.
const MOJIBAKE = /Ã|â€|Â/;

// Takes the file's raw bytes. Returns { ok, detail, problems }.
function devlogProblems(raw) {
  const problems = [];
  // Anywhere in the file, not only at the start: a merge that joins two saves
  // can leave one in the middle, and the one-liner this replaced caught that.
  if (raw.includes(Buffer.from([0xef, 0xbb, 0xbf]))) {
    problems.push("devlog.json has a BOM. Save it as UTF-8 without one.");
  }
  let entries;
  try {
    entries = JSON.parse(raw.toString("utf8").replace(/^﻿/, ""));
  } catch (err) {
    problems.push("devlog.json is not valid JSON: " + err.message
      + "\nA merge conflict marker left in the file is the usual cause.");
    return { ok: false, detail: "unreadable", problems };
  }
  if (!Array.isArray(entries)) {
    problems.push("devlog.json must be an array of entries.");
    return { ok: false, detail: "not an array", problems };
  }
  const label = (e, i) => `entry ${i + 1} (${(e && e.date) || "no date"}  ${String((e && e.title) || "").slice(0, 60)})`;
  const garbled = entries.filter((e) => MOJIBAKE.test(JSON.stringify(e)));
  if (garbled.length) {
    problems.push(`${garbled.length} devlog entry(ies) contain mojibake: devlog.json was saved as Windows-1252, not UTF-8.`
      + "\nRe-save it as UTF-8. If you resolved a merge conflict here, your editor is the cause."
      + garbled.slice(0, 5).map((e) => `\n  ${e.date}  ${String(e.title).slice(0, 60)}`).join(""));
  }
  entries.forEach((e, i) => {
    if (!e || typeof e !== "object" || Array.isArray(e)) {
      problems.push(`entry ${i + 1} is not an object.`);
      return;
    }
    if (typeof e.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) {
      problems.push(`${label(e, i)}: "date" must be YYYY-MM-DD.`);
    }
    if (typeof e.title !== "string" || !e.title.trim()) {
      problems.push(`${label(e, i)}: "title" is missing.`);
    }
  });
  return { ok: problems.length === 0, detail: `${entries.length} entries, clean UTF-8`, problems };
}

function checkDevlog(root = ROOT) {
  const file = path.join(root, "devlog.json");
  if (!fs.existsSync(file)) return { ok: false, detail: "missing", problems: ["devlog.json is missing."] };
  return devlogProblems(fs.readFileSync(file));
}

// ---- migrations -----------------------------------------------------------

// Reads APPLIED.md's table against the list of .sql files. Pure.
//   missing      files with no row. By APPLIED.md's own rule a file missing
//                from the list "has NOT been run", so a forgotten row and an
//                unrun migration look identical, which is how 045 and 066 sat
//                unlogged until 2026-11-29 with nothing noticing.
//   strangers    rows naming a file that is not in the folder (a rename).
//   unconfirmed  rows whose status does not begin "applied" or "live": the
//                migrations this log does not show as run on production.
function migrationLog(appliedText, sqlFiles) {
  const rows = new Map();
  for (const line of String(appliedText).split("\n")) {
    const m = /^\|\s*(\d{3}-[a-z0-9-]+\.sql)\s*\|([^|]*)\|/.exec(line);
    if (m && !rows.has(m[1])) rows.set(m[1], m[2].trim());
  }
  const files = [...sqlFiles].sort();
  return {
    rows,
    missing: files.filter((f) => !rows.has(f)),
    strangers: [...rows.keys()].filter((f) => !files.includes(f)),
    unconfirmed: files.filter((f) => rows.has(f) && !/^(applied|live)\b/i.test(rows.get(f))),
  };
}

function checkMigrations(root = ROOT) {
  const dir = path.join(root, "migrations");
  const sqlFiles = fs.readdirSync(dir).filter((f) => f.endsWith(".sql"));
  const log = migrationLog(fs.readFileSync(path.join(dir, "APPLIED.md"), "utf8"), sqlFiles);
  const problems = [];
  for (const f of log.missing) {
    problems.push(`migrations/${f} has no row in migrations/APPLIED.md. Add one saying whether it has been run on production.`);
  }
  for (const f of log.strangers) {
    problems.push(`migrations/APPLIED.md has a row for ${f}, which is not in the folder (renamed?).`);
  }
  const notes = log.unconfirmed.length
    ? [`Not shown as run on production (migrations/APPLIED.md): ${log.unconfirmed.join(", ")}.`,
       "Code that names their tables or columns cannot be relied on there until they are. Running one is the owner's call."]
    : [];
  return { ok: problems.length === 0, detail: `${sqlFiles.length} files, each with a row`, problems, notes };
}

// ---- smoke ----------------------------------------------------------------

async function checkSmoke(root = ROOT) {
  // Required here, not at the top: the boot helper belongs to the tests, and
  // the other two steps must keep working in a checkout that has none.
  const { boot } = require(path.join(root, "test", "helpers", "boot.js"));
  const problems = [];
  let srv;
  try {
    srv = await boot({});
  } catch (err) {
    return { ok: false, detail: "did not boot", problems: ["server.js did not start: " + ((err && err.message) || err)] };
  }
  try {
    const page = async (what, init) => {
      const r = await fetch(srv.base + "/", init);
      const body = await r.text();
      if (!r.ok || !/compninja/i.test(body)) problems.push(`${what} did not render (HTTP ${r.status}).`);
    };
    const health = await fetch(srv.base + "/healthz");
    if (!health.ok) problems.push(`/healthz answered ${health.status}.`);
    // fetch follows the account wall's redirect, as CI's `curl -L` does: what
    // matters is that a stranger lands on a rendered CompNinja page.
    await page("the page a signed-out visitor lands on");
    // Cookie PRESENCE is all the routing layer checks, so any value serves the app.
    await page("the app, for a request carrying a session cookie", { headers: { cookie: "cn_session=check-smoke" } });
  } catch (err) {
    problems.push("the server stopped answering: " + ((err && err.message) || err)
      + (srv.stderr() ? "\n" + srv.stderr().trim().slice(-500) : ""));
  } finally {
    srv.stop();
  }
  return { ok: problems.length === 0, detail: "boots and serves with no keys", problems };
}

// ---- running them ---------------------------------------------------------

const STEPS = { syntax: checkSyntax, devlog: checkDevlog, migrations: checkMigrations, smoke: checkSmoke };

async function main(argv) {
  const asked = argv.length ? argv : Object.keys(STEPS);
  const unknown = asked.filter((name) => !STEPS[name]);
  if (unknown.length) {
    console.error(`Unknown check: ${unknown.join(", ")}. The checks are: ${Object.keys(STEPS).join(", ")}.`);
    return 2;
  }
  let failed = 0;
  for (const name of asked) {
    const started = Date.now();
    let result;
    try {
      result = await STEPS[name]();
    } catch (err) {
      result = { ok: false, detail: "crashed", problems: [String((err && err.stack) || err)] };
    }
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`${result.ok ? "ok  " : "FAIL"}  ${name.padEnd(10)} ${result.detail}  (${seconds}s)`);
    const indent = (text) => text.split("\n").map((l) => "      " + l).join("\n");
    if (!result.ok) {
      failed += 1;
      for (const problem of result.problems) console.log(indent(problem));
    }
    // A note is said on a passing step too: it is a reminder, not a failure.
    for (const note of result.notes || []) console.log(indent(note));
  }
  if (!failed && asked.length === Object.keys(STEPS).length) {
    console.log("These are the quick checks. `npm test` is the verdict on behaviour.");
  }
  return failed ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
}

module.exports = {
  compileError, jsFiles, checkSyntax, devlogProblems, checkDevlog,
  migrationLog, checkMigrations, checkSmoke, MOJIBAKE, STEPS, main,
};
