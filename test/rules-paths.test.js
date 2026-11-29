// The per-feature notes under .claude/rules/ reach a session only through
// each file's `paths:` list: Claude Code loads a rules file when it opens a
// file one of those patterns matches. Three ways that goes wrong, each silent,
// so each is a build failure here instead of a line in the housekeeping
// checklist ("does each file's paths: list still match real files?"):
//
// 1. A pattern that matches nothing. Rename or delete a module and its
//    pattern is dead: the notes for that area stop loading, and the next
//    session changes the code without the rules that were written for it.
// 2. A rules file with no `paths:` at all. That one loads into EVERY session
//    whatever it is working on, and these files run to 100 KB and more.
// 3. CLAUDE.md's "Where everything else lives" table and the folder
//    disagreeing: a file the table never mentions is found only by luck, and
//    a row naming a file that is gone sends a reader nowhere.
//
// The glob reading here is the strict one: a pattern is matched from the repo
// root, `*` stops at a slash and `**` does not. A pattern that only matched
// by some looser reading would be reported dead, which is the safe mistake.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const RULES = path.join(ROOT, ".claude", "rules");

function repoFiles() {
  const out = [];
  (function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const next = rel ? rel + "/" + entry.name : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), next);
      else out.push(next);
    }
  })(ROOT, "");
  return out;
}

function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith("**/", i)) { out += "(?:.*/)?"; i += 2; continue; }
    if (glob.startsWith("**", i)) { out += ".*"; i += 1; continue; }
    const c = glob[i];
    if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + out + "$");
}

// The `paths:` list out of a rules file's front matter, or null when the file
// has no front matter or no such key.
function pathsOf(text) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!front) return null;
  const lines = front[1].split(/\r?\n/);
  const start = lines.findIndex((l) => /^paths:\s*$/.test(l));
  if (start < 0) return null;
  const out = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^\s+-\s+(.*?)\s*$/.exec(line);
    if (!item) break;
    out.push(item[1].replace(/^["']|["']$/g, ""));
  }
  return out;
}

const ruleFiles = fs.readdirSync(RULES).filter((f) => f.endsWith(".md")).sort();

test("the glob reader matches the way the patterns are written", () => {
  const hit = (glob, file) => globToRegExp(glob).test(file);
  assert.ok(hit("market-*.js", "market-snapshot.js"));
  assert.ok(!hit("market-*.js", "test/market-map.test.js"), "* stops at a slash, and a pattern starts at the root");
  assert.ok(hit("test/**", "test/helpers/boot.js"));
  assert.ok(hit("desktop-app/**", "desktop-app/main.js"));
  assert.ok(hit("scripts/*market*.js", "scripts/check-market-freshness.js"));
  assert.ok(hit("**/boot.js", "test/helpers/boot.js"));
  assert.ok(hit("index.html", "index.html"));
  assert.ok(!hit("index.html", "indexXhtml"), "a dot is a dot");
  assert.deepEqual(pathsOf('---\npaths:\n  - "a.js"\n  - test/**\n---\n# Title\n'), ["a.js", "test/**"]);
  assert.equal(pathsOf("# No front matter\n"), null);
  assert.equal(pathsOf("---\ntitle: x\n---\n"), null);
});

test("every rules file says which files load it", () => {
  for (const f of ruleFiles) {
    const paths = pathsOf(fs.readFileSync(path.join(RULES, f), "utf8"));
    assert.ok(paths && paths.length,
      `.claude/rules/${f} has no paths: list, so it would load into every session, whatever that session is doing`);
  }
});

test("every pattern in a paths: list still matches a real file", () => {
  const files = repoFiles();
  const dead = [];
  for (const f of ruleFiles) {
    for (const pattern of pathsOf(fs.readFileSync(path.join(RULES, f), "utf8")) || []) {
      const re = globToRegExp(pattern);
      if (!files.some((file) => re.test(file))) dead.push(`${f}: ${pattern}`);
    }
  }
  assert.deepEqual(dead, [],
    "these patterns match no file (renamed or deleted?), so the notes no longer load for that code");
});

test("CLAUDE.md's table and the rules folder name the same files", () => {
  const claude = fs.readFileSync(path.join(ROOT, "CLAUDE.md"), "utf8");
  const start = claude.indexOf("## Where everything else lives");
  assert.ok(start >= 0, "CLAUDE.md lost its \"Where everything else lives\" section");
  const next = claude.indexOf("\n## ", start + 4);
  const table = claude.slice(start, next < 0 ? undefined : next);
  const named = [...table.matchAll(/^\| `([a-z0-9-]+\.md)` \|/gm)].map((m) => m[1]).sort();
  assert.ok(named.length > 10, "could not read the table's rows");
  assert.deepEqual(named, ruleFiles,
    "a rules file with no row is found only by luck, and a row with no file sends a reader nowhere");
});
