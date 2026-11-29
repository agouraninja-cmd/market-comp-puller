// scripts/test-related.js: which test files a change selects, and why.
//
// The picker is a convenience, so the thing worth pinning is the direction it
// errs in. Picking a suite that did not need to run costs a second. Skipping
// one that did tells somebody their change is fine when it is not. Each rule
// below is tested for what it must catch, and the one deliberate blind spot
// (it does not climb through server.js) is tested as a decision, so a later
// edit cannot widen or narrow it by accident.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const R = require("../scripts/test-related.js");

const picked = (args) => R.selectTests(args).map((c) => c.test);

test("a file is named by a path that ends in it, with or without .js", () => {
  assert.ok(R.namesFile('const BULK = require("../bulk");', "bulk.js"));
  assert.ok(R.namesFile("require('../bulk.js')", "bulk.js"));
  assert.ok(R.namesFile('path.join(__dirname, "..", "valuation.js")', "valuation.js"));
  assert.ok(R.namesFile('require("../scripts/grant")', "scripts/grant.js"));
  assert.ok(R.namesFile("fs.readFileSync(`${ROOT}/index.html`)", "index.html"));
  assert.ok(R.namesFile('path.join(ROOT, "migrations", "APPLIED.md")', "migrations/APPLIED.md"));
});

test("a look-alike is not a name", () => {
  assert.ok(!R.namesFile('require("../bulk-page")', "bulk.js"), "bulk-page is another module");
  assert.ok(!R.namesFile('require("../org-bulk")', "bulk.js"));
  assert.ok(!R.namesFile("// bulk.js holds the rules", "bulk.js"), "prose is not a reference");
  // Ordinary words that happen to be file names: this is what picked suites
  // with nothing to do with scripts/check.js or desktop-app/main.js.
  assert.ok(!R.namesFile('git(["checkout", "main"]); const kind = "check";', "desktop-app/main.js"));
  assert.ok(!R.namesFile('const kind = "check";', "scripts/check.js"));
  assert.ok(!R.namesFile('"devlog"', "devlog.json"), "anything but JavaScript needs its whole name");
});

test("a suite is named after a module by its file name", () => {
  assert.ok(R.namedAfter("owner-lookup.test.js", "owner-lookup.js"));
  assert.ok(R.namedAfter("owner-lookup-run.test.js", "owner-lookup.js"));
  assert.ok(!R.namedAfter("owner.test.js", "owner-lookup.js"));
  assert.ok(!R.namedAfter("bulkhead.test.js", "bulk.js"), "a prefix must end at a dash or the suffix");
  assert.ok(!R.namedAfter("index.test.js", "index.html"), "only JavaScript has a suite named after it");
});

test("relative requires are read as repo paths", () => {
  assert.deepEqual(
    R.requiresOf("scripts/truth-test.js", 'const B = require("../bulk"); require("./grant.js"); require("node:fs"); require("fs");'),
    ["bulk.js", "scripts/grant.js"]);
  assert.deepEqual(R.requiresOf("bulk.js", "require('./market-seed.json')"), ["market-seed.json"]);
});

const SOURCES = {
  "valuation.js": "module.exports = {};",
  "bulk.js": 'const V = require("./valuation");',
  "bulk-page.js": 'const B = require("./bulk.js");',
  "server.js": 'require("./bulk"); require("./valuation"); require("./theme");',
  "theme.js": "module.exports = {};",
};

test("a change climbs to every module that requires it, and stops at server.js", () => {
  const why = R.affectedBy(["valuation.js"], SOURCES);
  assert.deepEqual([...why.keys()].sort(), ["bulk-page.js", "bulk.js", "valuation.js"]);
  assert.equal(why.get("bulk-page.js"), "valuation.js", "each is traced back to what actually changed");
  assert.ok(!why.has("server.js"), "climbing through server.js would select half the suite for any edit");
  assert.ok(R.HUBS.has("server.js"));
  // ...but server.js is in the change when it IS the change.
  assert.ok(R.affectedBy(["server.js"], SOURCES).has("server.js"));
});

const TESTS = {
  "valuation.test.js": 'const V = require("../valuation");',
  "bulk.test.js": 'const B = require("../bulk");',
  "bulk-run.test.js": 'const { boot } = require("./helpers/boot");',
  "bulk-page.test.js": 'const P = require("../bulk-page");',
  "theme.test.js": 'const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8"); require("../theme");',
  "routes.test.js": 'const { boot } = require("./helpers/boot");',
  "xlsx.test.js": 'const X = require("../xlsx"); const { make } = require("./helpers/make-xlsx");',
};
const HELPERS = {
  "boot.js": 'const SERVER = path.join(__dirname, "..", "..", "server.js");',
  "make-xlsx.js": "module.exports = {};",
};
const pick = (changed) => picked({ changed, tests: TESTS, helpers: HELPERS, sources: SOURCES });

test("a changed test file selects itself", () => {
  assert.deepEqual(pick(["test/xlsx.test.js"]), ["test/xlsx.test.js"]);
});

test("a changed helper selects every suite that requires it", () => {
  assert.deepEqual(pick(["test/helpers/boot.js"]), ["test/bulk-run.test.js", "test/routes.test.js"]);
  assert.deepEqual(pick(["test/helpers/make-xlsx.js"]), ["test/xlsx.test.js"]);
});

test("a changed module selects the suites that name it, are named after it, or test what requires it", () => {
  assert.deepEqual(pick(["valuation.js"]), [
    "test/bulk-page.test.js",   // bulk-page.js requires bulk.js requires valuation.js
    "test/bulk-run.test.js",    // named after bulk.js, which requires valuation.js
    "test/bulk.test.js",
    "test/valuation.test.js",
  ]);
  const reasons = Object.fromEntries(R.selectTests({ changed: ["valuation.js"], tests: TESTS, helpers: HELPERS, sources: SOURCES })
    .map((c) => [c.test, c.why]));
  assert.equal(reasons["test/valuation.test.js"], "names valuation.js");
  assert.match(reasons["test/bulk.test.js"], /bulk\.js \(which requires valuation\.js\)/, "the reason says how it got there");
});

test("the suites that boot the whole server run when server.js changes, and only then", () => {
  // routes.test.js names no module: it reaches server.js through the boot
  // helper, whose text counts as the suite's own.
  assert.ok(pick(["server.js"]).includes("test/routes.test.js"));
  assert.ok(pick(["server.js"]).includes("test/bulk-run.test.js"));
  assert.ok(!pick(["theme.js"]).includes("test/routes.test.js"),
    "theme.js is required by server.js, and that alone must not select the route suites");
  assert.deepEqual(pick(["theme.js"]), ["test/theme.test.js"]);
});

test("a file that is not JavaScript selects the suites that read it", () => {
  assert.deepEqual(pick(["index.html"]), ["test/theme.test.js"]);
  assert.deepEqual(pick(["README.md"]), [], "nothing names it, so nothing is picked and nothing is invented");
});

test("the command line: files, --list, --base, and what follows -- goes to node", () => {
  assert.deepEqual(R.parseArgs(["--list", "bulk.js", ".\\scripts\\grant.js"]),
    { list: true, base: "", files: ["bulk.js", "scripts/grant.js"], passthrough: [] });
  assert.equal(R.parseArgs(["--base", "HEAD~1"]).base, "HEAD~1");
  assert.equal(R.parseArgs(["--base=main"]).base, "main");
  assert.deepEqual(R.parseArgs(["bulk.js", "--", "--test-name-pattern=cap"]).passthrough, ["--test-name-pattern=cap"]);
  assert.equal(R.parseArgs(["--lst"]).unknown, "--lst", "a mistyped option is refused, not treated as a file");
});

// ---- against the repo as it stands -----------------------------------------

const read = (dir) => Object.fromEntries(fs.readdirSync(path.join(ROOT, dir))
  .filter((n) => n.endsWith(".js"))
  .map((n) => [n, fs.readFileSync(path.join(ROOT, dir, n), "utf8")]));
const realTests = Object.fromEntries(Object.entries(read("test")).filter(([n]) => n.endsWith(".test.js")));
const realHelpers = read(path.join("test", "helpers"));
const realSources = { ...read("."), ...Object.fromEntries(Object.entries(read("scripts")).map(([n, t]) => ["scripts/" + n, t])) };
const real = (changed) => picked({ changed, tests: realTests, helpers: realHelpers, sources: realSources });

test("in this repo, a module's own suites are always among those picked", () => {
  // The route suite of each of these names no module anywhere in its text, so
  // only the file-name rule ties it to the module it exists for.
  for (const [mod, suites] of [
    ["owner-lookup.js", ["test/owner-lookup.test.js", "test/owner-lookup-run.test.js"]],
    ["bov-desk.js", ["test/bov-desk.test.js", "test/bov-desk-run.test.js"]],
    ["comp-fit.js", ["test/comp-fit.test.js", "test/comp-fit-run.test.js"]],
    ["valuation.js", ["test/valuation.test.js", "test/bulk.test.js"]],
  ]) {
    const got = real([mod]);
    for (const suite of suites) assert.ok(got.includes(suite), `${mod} did not select ${suite}`);
  }
});

test("in this repo, a leaf module selects a handful of suites and server.js selects every one that boots it", () => {
  const total = Object.keys(realTests).length;
  const leaf = real(["owner-lookup.js"]);
  assert.ok(leaf.length >= 2 && leaf.length < total / 4,
    `owner-lookup.js selected ${leaf.length} of ${total}: the picker has stopped being selective`);

  const booting = Object.entries(realTests)
    .filter(([, text]) => R.namesFile(text, "helpers/boot.js")).map(([n]) => "test/" + n);
  assert.ok(booting.length > 50, "expected the many route suites that use the boot helper");
  const forServer = new Set(real(["server.js"]));
  for (const suite of booting) assert.ok(forServer.has(suite), `a server.js change skipped ${suite}`);
});

test("requiring the picker runs nothing", () => {
  // If it ran on require, this file would have spawned the suite inside itself.
  assert.equal(typeof R.main, "function");
});
