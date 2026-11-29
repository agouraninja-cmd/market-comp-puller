#!/usr/bin/env node
// Run only the test files that have something to do with what changed.
//
//   npm run test:changed                       what differs from origin/main, plus
//                                              anything uncommitted or brand new
//   node scripts/test-related.js bulk.js       the tests for the files you name
//   node scripts/test-related.js --list        say which files and why; run nothing
//   node scripts/test-related.js --base HEAD~1 compare against something else
//   node scripts/test-related.js bulk.js -- --test-name-pattern=cap
//                                              everything after -- goes to node
//
// WHY THIS EXISTS. The suite is about 240 files and takes over a minute, and
// most changes touch one module whose tests are two or three of those files
// and run in a second or two. Without this the choices were to wait for all of
// it after every edit or to guess which files mattered, and the guess is the
// one that goes wrong: on 2026-11-29 the median source file was named by TWO
// test files, and nothing but a grep said which two.
//
// THIS IS THE QUICK LOOP, NOT THE VERDICT. It picks tests by NAME, and a name
// can miss a real dependency (see "What it cannot see"). `npm test` before a
// push, and CI on every push, are still what decide whether the change is
// good. It prints that every time, because a green run of nine files reads
// exactly like a green run of everything.
//
// HOW A TEST FILE IS CHOSEN. Any one of these is enough:
//   1. It is itself one of the changed files.
//   2. A helper it requires from test/helpers/ changed.
//   3. It NAMES a changed file: a quoted path ending in that file's name, in
//      the test or in a helper it requires. `require("../bulk")`,
//      `path.join(root, "index.html")` and `"APPLIED.md"` all count. This is
//      what catches the many suites that read a file's source to pin a rule.
//   4. It is NAMED AFTER a changed file: owner-lookup.js selects
//      owner-lookup.test.js and owner-lookup-run.test.js. The route suites
//      boot the whole server and name no module at all, so the file name is
//      the only thing that ties them to the module they exist for.
//   5. It qualifies by 3 or 4 for a module that REQUIRES a changed module,
//      followed all the way up (valuation.js -> bulk.js -> bulk's tests).
//
// WHAT IT CANNOT SEE, on purpose.
//   - server.js requires nearly every module, so following a change up
//     through it would select the half of the suite that boots a server, for
//     any edit at all. The climb in rule 5 therefore STOPS at server.js: its
//     tests run only when server.js itself changed. A module change that
//     breaks a route is caught by that module's own -run suite (rule 4) when
//     it has one, and by `npm test` when it does not.
//   - A script the page loads with a <script src> is not a require. A change
//     to one runs its own tests, not the suites that read index.html.
//   - Anything a test reaches without naming it.
//
// Zero dependencies. Requiring this file runs nothing.
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");

// Files rule 5 never climbs THROUGH. A hub is still selected for when it is
// itself in the change.
const HUBS = new Set(["server.js"]);

const posix = (p) => String(p).replace(/\\/g, "/").replace(/^\.\//, "");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Does `text` name `file`? A quoted string, or the tail of a quoted path,
// that ends in the file's name. After a slash a .js file may be named without
// its extension, as require("../bulk") does. A bare quoted word needs the
// extension: "check" and "main" are ordinary words, and counting them as
// scripts/check.js and desktop-app/main.js picked suites that had nothing to
// do with either. Anything that is not JavaScript needs its whole name.
function namesFile(text, file) {
  const base = path.posix.basename(posix(file));
  if (!base) return false;
  const quote = "[\"'`]";
  if (!base.endsWith(".js")) return new RegExp("[\"'`/]" + escapeRe(base) + quote).test(text);
  const stem = escapeRe(base.slice(0, -3));
  return new RegExp("(?:/" + stem + "(?:\\.js)?|" + quote + stem + "\\.js)" + quote).test(text);
}

// Is the test file `testName` (a bare file name) named after `file`?
function namedAfter(testName, file) {
  const base = path.posix.basename(posix(file));
  if (!base.endsWith(".js")) return false;
  const stem = base.slice(0, -3);
  return testName === stem + ".test.js" || testName.startsWith(stem + "-");
}

// The relative requires in a source file, as repo-relative paths.
function requiresOf(file, text) {
  const out = [];
  const dir = path.posix.dirname(posix(file));
  for (const m of text.matchAll(/require\(\s*["'`](\.{1,2}\/[^"'`]+)["'`]\s*\)/g)) {
    let target = path.posix.normalize(path.posix.join(dir, m[1]));
    if (!/\.(js|json)$/.test(target)) target += ".js";
    out.push(target);
  }
  return out;
}

// Everything that could be affected by the change: the changed files, then
// every module that requires one of them, and so on up, never through a hub.
// `sources` is { repoRelativePath: text } for the non-test JavaScript.
function affectedBy(changed, sources) {
  const requiredBy = new Map();
  for (const [file, text] of Object.entries(sources)) {
    for (const dep of requiresOf(file, text)) {
      if (!requiredBy.has(dep)) requiredBy.set(dep, new Set());
      requiredBy.get(dep).add(file);
    }
  }
  const why = new Map(); // file -> the changed file it leads back to
  const queue = [];
  for (const file of changed.map(posix)) {
    if (!why.has(file)) { why.set(file, file); queue.push(file); }
  }
  while (queue.length) {
    const file = queue.shift();
    for (const parent of requiredBy.get(file) || []) {
      if (why.has(parent) || HUBS.has(parent)) continue;
      why.set(parent, why.get(file));
      queue.push(parent);
    }
  }
  return why;
}

// Pure: which test files to run, and one reason each.
//   changed  repo-relative paths
//   tests    { "bulk.test.js": text }      the files in test/
//   helpers  { "boot.js": text }           the files in test/helpers/
//   sources  { "bulk.js": text, ... }      non-test JavaScript, for rule 5
// Returns [{ test: "test/bulk.test.js", why: "names bulk.js" }], sorted.
function selectTests({ changed, tests, helpers = {}, sources = {} }) {
  const changedSet = new Set(changed.map(posix));
  const affected = affectedBy([...changedSet], sources);
  const reasons = new Map();
  const pick = (name, why) => { if (!reasons.has(name)) reasons.set(name, why); };
  const via = (file) => (affected.get(file) === file ? file : `${file} (which requires ${affected.get(file)})`);

  for (const [name, text] of Object.entries(tests)) {
    if (changedSet.has("test/" + name)) { pick(name, "changed"); continue; }
    const used = Object.keys(helpers).filter((h) => namesFile(text, "helpers/" + h));
    const changedHelper = used.find((h) => changedSet.has("test/helpers/" + h));
    if (changedHelper) { pick(name, `requires test/helpers/${changedHelper}`); continue; }
    const reach = text + used.map((h) => "\n" + helpers[h]).join("");
    for (const file of affected.keys()) {
      if (file.startsWith("test/")) continue;
      if (namesFile(reach, file)) { pick(name, `names ${via(file)}`); break; }
      if (namedAfter(name, file)) { pick(name, `named after ${via(file)}`); break; }
    }
  }
  return [...reasons].map(([name, why]) => ({ test: "test/" + name, why }))
    .sort((a, b) => a.test.localeCompare(b.test));
}

// ---- the parts that touch git and the disk --------------------------------

function git(args, root = ROOT) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

// What differs from the base (committed on this branch, staged, or edited),
// plus files git has never seen. The base is where this branch left
// origin/main, so a branch behind main is not charged with main's changes.
function changedFromGit(base, root = ROOT) {
  let from = base;
  if (!from) {
    for (const ref of ["origin/main", "main"]) {
      const mergeBase = git(["merge-base", ref, "HEAD"], root);
      if (mergeBase) { from = mergeBase.trim(); break; }
    }
  }
  const lines = (out) => (out || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const diff = git(["diff", "--name-only", from || "HEAD"], root);
  if (diff === null) return null;
  const untracked = git(["ls-files", "--others", "--exclude-standard"], root);
  return { base: from || "HEAD", files: [...new Set([...lines(diff), ...lines(untracked)])].map(posix) };
}

function readFolder(dir, keep) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    if (keep(name)) out[name] = fs.readFileSync(path.join(dir, name), "utf8");
  }
  return out;
}

// Non-test JavaScript, for the require graph. Tracked files only would miss a
// module written a minute ago, so this asks git for both and reads what exists.
function readSources(root = ROOT) {
  const listed = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.js"], root);
  const names = listed === null
    ? fs.readdirSync(root).filter((f) => f.endsWith(".js"))
    : listed.split("\0").filter(Boolean);
  const out = {};
  for (const name of names.map(posix)) {
    if (name.startsWith("test/") || name.includes("node_modules/")) continue;
    const full = path.join(root, name);
    if (fs.existsSync(full)) out[name] = fs.readFileSync(full, "utf8");
  }
  return out;
}

function parseArgs(argv) {
  const opts = { list: false, base: "", files: [], passthrough: [] };
  const rest = [...argv];
  while (rest.length) {
    const arg = rest.shift();
    if (arg === "--") { opts.passthrough = rest.splice(0); break; }
    if (arg === "--list") opts.list = true;
    else if (arg === "--base") opts.base = rest.shift() || "";
    else if (arg.startsWith("--base=")) opts.base = arg.slice(7);
    else if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg.startsWith("-")) opts.unknown = arg;
    else opts.files.push(posix(arg));
  }
  return opts;
}

function main(argv, root = ROOT) {
  const opts = parseArgs(argv);
  if (opts.help || opts.unknown) {
    if (opts.unknown) console.error(`Unknown option ${opts.unknown}.`);
    console.log("Usage: node scripts/test-related.js [--list] [--base <ref>] [file ...] [-- <node --test options>]");
    return opts.unknown ? 2 : 0;
  }
  let changed = opts.files;
  let against = "";
  if (!changed.length) {
    const found = changedFromGit(opts.base, root);
    if (!found) {
      console.error("Could not ask git what changed. Name the files instead: node scripts/test-related.js bulk.js");
      return 2;
    }
    changed = found.files;
    against = ` since ${found.base.slice(0, 12)}`;
  }
  const tests = readFolder(path.join(root, "test"), (n) => n.endsWith(".test.js"));
  const total = Object.keys(tests).length;
  if (!changed.length) {
    console.log(`Nothing has changed${against}, so there is nothing to pick. \`npm test\` runs all ${total} files.`);
    return 0;
  }
  const chosen = selectTests({
    changed,
    tests,
    helpers: readFolder(path.join(root, "test", "helpers"), (n) => n.endsWith(".js")),
    sources: readSources(root),
  });
  console.log(`${changed.length} changed file${changed.length === 1 ? "" : "s"}${against}: `
    + changed.slice(0, 8).join(", ") + (changed.length > 8 ? `, and ${changed.length - 8} more` : ""));
  if (!chosen.length) {
    console.log(`No test file names any of them. Nothing was run; \`npm test\` runs all ${total}.`);
    return 0;
  }
  if (opts.list) {
    for (const { test, why } of chosen) console.log(`  ${test}  (${why})`);
    console.log(`${chosen.length} of ${total} test files. Nothing was run (--list).`);
    return 0;
  }
  console.log(`Running ${chosen.length} of ${total} test files. \`--list\` says why each was picked.`);
  const run = spawnSync(process.execPath, ["--test", ...opts.passthrough, ...chosen.map((c) => c.test)],
    { cwd: root, stdio: "inherit" });
  const code = run.status === null ? 1 : run.status;
  console.log(`\nThat was ${chosen.length} of ${total} test files, picked by name. `
    + (code === 0 ? "It is the quick loop: `npm test` before you push is the verdict."
                  : "Fix what failed, then `npm test` before you push."));
  return code;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { namesFile, namedAfter, requiresOf, affectedBy, selectTests, changedFromGit, parseArgs, main, HUBS };
