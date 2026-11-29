# Database migrations

Every Supabase schema change lives here as a numbered `.sql` file, in the order
it was written. [APPLIED.md](APPLIED.md) records which files have been run on
the production database. Together they answer, in ten seconds, the question
that used to live only in the owner's head: **is the live database up to date
with the code?**

## The routine

**Before (or with) any deploy that changes the schema:**

1. Write the change as the next numbered file: `012-something.sql`,
   `013-something.sql`, ...
2. Open the [Supabase SQL editor](https://supabase.com/dashboard) and run it.
3. Add a line to `APPLIED.md` with the date.
4. Commit both files together with the code change that needs them.

A migration written but not run yet still gets its row in step 3, saying so
(`**NOT YET APPLIED**`, as 067's does). Since 2026-11-29 the suite fails on a
file with no row at all (`test/migrations.test.js`), because no row and "never
run" read the same and 045 and 066 went unlogged that way. And
`npm run check` lists, every time, the migrations whose row does not start
"applied" or "live", so a pending one is said out loud instead of waiting for
somebody to open this folder:

```bash
node scripts/check.js migrations
```

That reads the LOG. It cannot see the database; `verify.js` below does.

**To check whether prod is current:**

```bash
node migrations/verify.js
```

Read-only — it asks the live database which expected tables and columns are
actually there, and exits non-zero listing what is missing, grouped by the
migration that creates it. There is still no runner and no framework: applying
a migration is you, the SQL editor, and a line in `APPLIED.md`. This only
checks that the record is true, because `APPLIED.md` is a claim and 004 is the
proof that claims can be wrong.

## Why this exists

This app is deliberately forgiving: when a database write fails it falls back
to a local file and keeps going. That is great for uptime and terrible for
noticing a missed schema change. In July 2026 the ALTER in `004` shipped in
code but was never run in Supabase; every corpus insert silently failed for
weeks while the logs looked healthy. The `/admin` corpus-health banner catches
that case after the fact; this folder is the practice that prevents it.

## Conventions

- Files are append-only. Never edit a migration that has already been applied
  to prod; write a new numbered file that alters it instead.
- Prefer `if not exists` / `add column if not exists` so a re-run is harmless.
- Keep the "why" as SQL comments in the file, the same way server.js keeps it
  in code comments.
- server.js keeps a one-line pointer comment (`-- see migrations/NNN-*.sql`)
  where each DDL block used to live, so code and schema stay cross-referenced.
- `000` and `010` are *reconstructions* of tables that were created by hand
  before this folder existed. They document the shape; they were never run as
  files and must not be run against prod.
- New per-comp fields (the `add-comp-field` skill) always need a migration
  here: a new `comp_corpus` column, run BEFORE the deploy.
