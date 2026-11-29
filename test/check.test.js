// scripts/check.js: the quick checks, and the two of CI's steps that run it.
//
// Three things are held here. The rules themselves (what counts as a syntax
// error, what counts as a damaged devlog). The repo as it stands: every
// JavaScript file compiles and devlog.json is clean, so `npm test` says so on
// the machine that made the mistake instead of CI saying it after the push.
// And the wiring: ci.yml and package.json really call the script, because a
// check that exists and is called from nowhere protects nothing.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const CHECK = require("../scripts/check.js");

test("a syntax error is found however deep it is, without running anything", () => {
  // Buried in a function nothing calls: the case a "does it load" check misses.
  const deep = "function a(){ function b(){ return function(){ const x = ; }; } }\n";
  assert.notEqual(CHECK.compileError(deep, "deep.js"), "");
  // Never executed: this would throw if it ran.
  assert.equal(CHECK.compileError("throw new Error('the file was run');\n", "run.js"), "");
});

test("what Node allows in a CommonJS file is not called an error", () => {
  assert.equal(CHECK.compileError("#!/usr/bin/env node\nconst a = 1;\n", "shebang.js"), "");
  assert.equal(CHECK.compileError("if (process.env.X) return;\nconst a = 1;\n", "return.js"), "",
    "a top-level return is legal inside the module wrapper");
  assert.equal(CHECK.compileError("﻿const a = 1;\n", "bom.js"), "");
});

test("every JavaScript file in the repo compiles", () => {
  const result = CHECK.checkSyntax(ROOT);
  assert.deepEqual(result.problems, [], "a file has a syntax error; `node scripts/check.js syntax` prints it");
  const files = CHECK.jsFiles(ROOT);
  for (const must of ["server.js", "valuation.js", "scripts/check.js", "test/check.test.js", "desktop-app/main.js"]) {
    assert.ok(files.includes(must), `${must} is not in the list being checked`);
  }
  assert.ok(!files.some((f) => f.includes("node_modules/")), "node_modules is not ours to check");
});

const entry = (over) => ({ date: "2026-11-29", type: "fix", title: "A title", details: "", ...over });
const bytes = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8");

test("a clean devlog passes, and ordinary non-ASCII is not damage", () => {
  const fine = [entry({ title: "Em dash — curly “quotes”, an arrow → and a café" }),
    entry({ details: "emoji 🚀 are fine too" })];
  const result = CHECK.devlogProblems(bytes(fine));
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
});

test("a devlog saved as Windows-1252 is caught", () => {
  // The real failure: the UTF-8 bytes of an em dash read back as Windows-1252
  // and saved again, which is the three characters written out below.
  const garbled = "â€”";
  const result = CHECK.devlogProblems(bytes([entry(), entry({ title: "Broken " + garbled + " here" })]));
  assert.equal(result.ok, false);
  assert.match(result.problems.join("\n"), /mojibake/);
  assert.match(result.problems.join("\n"), /Broken/, "it names the entry so somebody can find it");
});

test("a BOM, a merge conflict and a shapeless entry are each caught", () => {
  const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes([entry()])]);
  assert.match(CHECK.devlogProblems(withBom).problems.join("\n"), /BOM/);
  // One left in the middle by a merge of two saves is the same damage.
  const midBom = bytes([entry(), entry({ details: "joined ﻿ here" })]);
  assert.match(CHECK.devlogProblems(midBom).problems.join("\n"), /BOM/);

  const conflict = '[\n<<<<<<< HEAD\n{"date":"2026-11-29","title":"a"}\n=======\n{"date":"2026-11-29","title":"b"}\n>>>>>>> main\n]';
  const broken = CHECK.devlogProblems(bytes(conflict));
  assert.equal(broken.ok, false);
  assert.match(broken.problems.join("\n"), /not valid JSON/);

  assert.match(CHECK.devlogProblems(bytes({ not: "an array" })).problems.join("\n"), /array/);
  assert.match(CHECK.devlogProblems(bytes([entry({ date: "11/29/2026" })])).problems.join("\n"), /YYYY-MM-DD/);
  assert.match(CHECK.devlogProblems(bytes([entry({ title: "  " })])).problems.join("\n"), /title/);
});

test("the pattern is the one the housekeeping skill tells people to test for", () => {
  const skill = fs.readFileSync(path.join(ROOT, ".claude", "skills", "housekeeping", "SKILL.md"), "utf8");
  for (const piece of CHECK.MOJIBAKE.source.split("|")) {
    assert.ok(skill.includes(piece), `the housekeeping skill no longer mentions ${JSON.stringify(piece)}`);
  }
});

test("the committed devlog.json is clean", () => {
  const result = CHECK.checkDevlog(ROOT);
  assert.deepEqual(result.problems, [], "`node scripts/check.js devlog` prints the same thing");
});

test("an unknown check is refused, not skipped", async () => {
  const said = [];
  const realError = console.error;
  console.error = (line) => said.push(String(line));
  try {
    assert.equal(await CHECK.main(["sintax"]), 2);
  } finally {
    console.error = realError;
  }
  assert.match(said.join("\n"), /Unknown check: sintax/);
});

test("CI and package.json really call it", () => {
  const ci = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  assert.match(ci, /^\s*run: node scripts\/check\.js syntax\s*$/m, "ci.yml no longer runs the syntax check");
  assert.match(ci, /^\s*run: node scripts\/check\.js devlog\s*$/m, "ci.yml no longer runs the devlog check");
  // CI's own boot is with NOTHING set, which only CI can do (see the header of
  // scripts/check.js). It must not be swapped for the script's blanked one.
  assert.match(ci, /PORT=3199 node server\.js &/, "ci.yml lost its bare-environment boot");

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.scripts.check, "node scripts/check.js");
  assert.equal(pkg.scripts["test:changed"], "node scripts/test-related.js");
  // The deploy gate and the suite's own command are not this file's to change.
  assert.equal(pkg.scripts.prestart, "node --check server.js");
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.js"');
});
