# Admin dashboard and database performance: everything measured

Status: partly shipped (2026-12-07). Shipped: one request for the login check
and data, one login check per request, one D1 batch per dashboard page, the
`Listing` counters (option B), and automated migrations on deploy (section 5).
Not done: `getClaims()`/verification cache (keeps `getUser()` per `AGENTS.md`),
FTS search (would break `wrangler d1 export`), item previews, totals table,
keyset pagination, merged search count.
Written 2026-12-06/07, after the query-only changes in `perf/lighter-cron` and
`perf/admin-queries`.

Update (2026-12-07): admin auth moved from Supabase to Cloudflare Access, so
the `getUser()` / `getClaims()` options in section 3 no longer apply. The login
check is now a local token verification (`src/backend/auth.ts`), and each
admin response reports it in `Server-Timing`.

## The short answer

**Schema migrations will not make the admin dashboard noticeably faster.** All
SQL in a dashboard load takes about 5 ms. The load itself takes about 1.5 s,
almost all of it in the Supabase login check and in network round trips. Schema
changes reduce D1 _rows read_ (cost and headroom), not perceived speed, at
misorter's size.

What would make the dashboard faster, in order:

| Rank | Change                                                                                                  | Schema? | Dashboard time saved                | Evidence                                     |
| ---- | ------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------- | -------------------------------------------- |
| 1    | Verify the admin login without calling Supabase each time (`getClaims()` or a short verification cache) | No      | **~1 s per load** (est.)            | 1,230 ms login check in production           |
| 2    | Send the login check and the data in one request; check the login once per request                      | No      | ~150–300 ms (est.)                  | 2 requests run one after the other today     |
| 3    | Load the dashboard's 4 queries in one D1 batch                                                          | No      | ~60–70 ms (est.)                    | ~65 ms per sequential D1 round trip from LAX |
| 4    | Send item previews, load full items on expand                                                           | No      | ~1 ms server; 36 KB → 12 KB gzipped | Measured on production data                  |
| 5    | Any schema option below                                                                                 | Yes     | under 5 ms                          | Measured                                     |

Ranks 1–4 need no migration. Rank 1 changes a security rule in `AGENTS.md`, so
it needs a decision (details below).

## 1. Where dashboard time goes (production)

Only one admin session appears in the last 7 days of Workers logs
(2026-12-05, LAX):

| Request                                                    | Wall time | CPU   | What it does                                                             |
| ---------------------------------------------------------- | --------- | ----- | ------------------------------------------------------------------------ |
| `auth.getCurrentUser`                                      | 1,230 ms  | 13 ms | Route guard: Supabase `auth.getUser()`                                   |
| `activity.getRecent` + `listing.getAllPaginated` (batched) | 293 ms    | 29 ms | Supabase `getUser()` again (once per procedure) + 2 sequential D1 stages |

The route guard (`beforeLoad`) waits for the first request before the page asks
for data, so the two run back to back: about 1.5 s of server time before the
table fills. Inside the data request, SQL execution is about 5 ms (measured
below); the rest is the login check, D1 round trips, and serializing the
response.

**D1 round trip cost (estimated).** From LAX, a list served from KV took
8–9 ms, while a missing list (KV miss, then 2 sequential D1 queries) took
149 ms. That puts one Worker-to-D1 round trip at roughly 60–70 ms, even though
each query runs in under 1 ms on the database.

**Unknown: why the first login check took 1.2 s.** It may include a session
refresh, a cold Worker start, or Supabase latency. Before choosing between the
auth options, add timing (for example a `Server-Timing` header with auth, D1
and serialization durations) and measure real loads. Everything marked "est."
in this document is reasoned from the logs above, not measured.

## 2. Every option, compared

"Rows read" is D1's billing metric (`meta.rows_read`). Rows-read numbers are
measured on a local D1 loaded from the 2026-12-06 production backup (911 lists,
30,413 items, 4,280 visits), which reproduces production's numbers exactly for
every baseline query. Production was only read, never changed.

### No schema change

| Option                                                            | Measured                                                              | Dashboard effect            | Status                                         |
| ----------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------- | ---------------------------------------------- |
| List pages in `id` order                                          | Page 1: 1,822 → 50 rows; Has Items 2,733 → 100                        | <1 ms                       | _Shipped_ (`perf/admin-queries`)               |
| Item lookups in index order                                       | 6,380 → 3,240 rows; 10.3 → 4.9 ms                                     | ~5 ms                       | _Shipped_                                      |
| Featured ranking via the date index                               | 6,116 → 159 rows                                                      | Homepage cron only          | _Shipped_ (`perf/lighter-cron`)                |
| Login check + data in one request, login checked once per request | —                                                                     | ~150–300 ms (est.)          | _Shipped_                                      |
| Dashboard queries in one `db.batch`                               | 2 sequential D1 stages → 1                                            | ~60–70 ms (est.)            | _Shipped_                                      |
| Item previews (20 per list) + full items on expand/export         | 141.6 KB → 41.9 KB (36.3 → 11.8 KB gzipped); serialize 1.15 → 0.33 ms | ~1 ms server; less transfer | Optional; needs a UI change for expand and CSV |
| Merge search page + count into one query                          | "love" 24,981 → 20,968 rows; no match 64,468 → 32,237                 | ~2–5 ms on search           | Optional                                       |
| Keyset pagination                                                 | Page 18: 900 → 50 rows, same rows                                     | <1 ms                       | Not worth it: the UI jumps to page numbers     |
| `PRAGMA optimize` / `ANALYZE`                                     | Plan unchanged, 4,285 → 4,285 rows                                    | None                        | Rejected: the `INDEXED BY` hint stays          |

### Schema change

| Option                                            | Measured                                                                             | Dashboard effect          | Cost                                                                      | Verdict                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------- |
| A. FTS5 trigram search                            | Rare word 64,468 → 4 rows; "love" 24,981 → 3,079; "the" 18,935 → 9,540; same results | Search ~4–10 ms → ~0–2 ms | +1.8 MB (+65%), +32% writes per new list, **breaks `wrangler d1 export`** | Only if search matters and backups don't use export |
| B. Item/visit counters on `Listing`               | Empty filter 1,822 → 1; counts ~2× fewer; visit query removed (264 → 0)              | ~1 ms                     | +16 KB, no extra writes                                                   | _Shipped_ (Empty 3,645 → 4 rows)                    |
| C. One-row totals table                           | `count(*)` 911 → 1                                                                   | <0.5 ms                   | 1 write per create/delete                                                 | Only at much larger scale                           |
| D. Covering index `Item(listingLabel, id, value)` | 3,240 → 3,240 (no change)                                                            | None                      | +1.3 MB                                                                   | Rejected                                            |
| E. Index on `Listing(createdAt)`                  | —                                                                                    | None                      | Index writes                                                              | Rejected: `id` order is equivalent (shipped)        |
| F. Integer foreign keys instead of labels         | Not measured                                                                         | Small                     | Rewrites every item and visit                                             | Rejected at this size                               |

## 3. Auth options in detail (the real bottleneck)

Every protected tRPC procedure calls `getVerifiedUser()`, which calls Supabase
`auth.getUser()` over the network. A batched request with two protected
procedures makes two Supabase calls.

1. **Check the login once per request.** Memoize the verified user on the tRPC
   context. Halves Supabase calls for batched requests. Same security.
2. **Send the guard and the data together.** Start `getAllPaginated` and
   `activity.getRecent` in the route's `beforeLoad` alongside
   `auth.getCurrentUser`. tRPC's batch link sends them as one HTTP request, and
   with (1) one Supabase call covers all three. The data endpoints are already
   protected, so an expired session still gets 401 and the redirect. Same
   security; saves one request and one Supabase call (est. 150–300 ms).
3. **Verify the session token locally with `auth.getClaims()`.** Checks the
   JWT signature against cached signing keys instead of calling Supabase.
   Expected to cut ~1 s per load (est.), and only works if the Supabase project
   uses asymmetric JWT signing keys. Trade-off: a session revoked in Supabase
   stays valid until its token expires (1 hour by default). `AGENTS.md`
   currently requires `getUser()`, so this needs your decision. A middle ground
   is `getClaims()` for reads and `getUser()` for deletes and notice changes.
4. **Short verification cache.** Cache "this token is valid" for about 60 s,
   keyed by a hash of the token. Repeat loads within a minute skip Supabase;
   revocation takes up to 60 s to apply. Weaker than (1)–(2), simpler than (3).

## 4. Schema option details

### A. Full-text search (FTS5 trigram)

Admin search uses `LIKE '%term%'`, which no index can serve, so every search
scans all 30,413 items twice (page and count). FTS5 with the `trigram`
tokenizer indexes every 3-character substring. D1 supports it (verified).

Measured (page + count, rows read; results identical to `LIKE` for all terms):

| Term              | Matching lists | Before | After |
| ----------------- | -------------- | ------ | ----- |
| `zzqx` (no match) | 0              | 64,468 | 4     |
| `kara kara`       | 3              | 64,420 | 33    |
| `Taylor`          | 4              | 64,374 | 44    |
| `love`            | 259            | 24,981 | 3,079 |
| `the`             | 346            | 18,935 | 9,540 |

Costs and caveats:

- **Backups: verified to break.** With the FTS tables present, local
  `wrangler d1 export` fails with "D1 Export error: cannot export databases
  with Virtual Tables (fts5)". The `--compatibility sqlite3_cli_only` format
  includes virtual tables but is remote-only and "cannot be imported into D1".
  An export-based backup would have to drop the FTS tables before each export
  and rebuild them after. Time Travel was not tested with FTS.
- Storage 2.74 MB → 4.53 MB. Creating a 33-item list writes 139 rows instead
  of 105. Visits are unaffected (the Listing trigger fires only on label/title
  changes).
- Terms under 3 characters can't use the index; keep `LIKE` for those.
- Trigram matching ignores case for all scripts; `LIKE` only for ASCII, so
  non-ASCII results can differ slightly.
- Quote the term as an FTS phrase (`"love"`, inner quotes doubled); `ESCAPE` is
  not supported.

SQL: see `20261206120100_search_fts.sql` in section 5.

Query shape:

```sql
WITH m AS (
  SELECT rowid AS id FROM ListingSearch WHERE ListingSearch MATCH ?1
  UNION
  SELECT l.id FROM ItemSearch s
  JOIN Item i ON i.id = s.rowid
  JOIN Listing l ON l.label = i.listingLabel
  WHERE ItemSearch MATCH ?1)
SELECT id, label, title, createdAt, updatedAt FROM Listing
WHERE id IN m ORDER BY id DESC LIMIT ? OFFSET ?;
```

### B. Item and visit counters on `Listing`

Store `itemCount` and `visitCount` on each list, with partial indexes for the
Empty and Unvisited cases. Keep them current inside statements that already
run, so no extra rows are written:

- `listing.create`: set `itemCount` in the `Listing` insert.
- `updateListingVisited`: add `visitCount = visitCount + 1` to the existing
  `UPDATE Listing SET updatedAt = ...` (measured: still 5 rows written per
  visit).

Avoid triggers on `Item` for this; they rewrite the `Listing` row once per item
(about +33 writes per new list).

| Query                               | Before        | After             |
| ----------------------------------- | ------------- | ----------------- |
| Empty filter count / page           | 1,822 / 1,823 | 1 / 1             |
| Has Items count (`total − empty`)   | 1,822         | 912               |
| Visited count (`total − unvisited`) | 1,647         | 1,086             |
| Visit counts per page               | 264           | 0 (query removed) |

Risk: counters drift if rows are written outside the app (manual SQL). Keep the
backfill `UPDATE` as a repair query in `DEPLOYMENT.md`.

## 5. How a schema migration would be run

The repo's tooling: drizzle-kit generates migrations into `drizzle/`,
`scripts/sync-d1-migrations.ts` copies them flat into `migrations/`, and
Wrangler applies them. Wrangler records each applied file in the
`d1_migrations` table and skips files already applied.

**Rehearsed:** both migrations below were applied with `wrangler d1 migrations
apply` to a local copy of production in **1.3 s total**, including Wrangler
startup. Afterwards, the counters matched a fresh count on all 911 lists, FTS
returned the same 259 lists as `LIKE` for "love", and the current app's insert
statements (which don't know the new columns) still worked and were indexed.

### Steps

1. **Write the migration.**
   - Counters (B): add the columns and partial indexes in
     `src/db/schema.ts` (`integer(...).default(0).notNull()`,
     `index(...).on(...).where(sql\`...\`)`), run `bun run db:generate`, then
append the backfill `UPDATE` to the generated SQL.
   - FTS (A): drizzle-kit can't model virtual tables or triggers. Create an
     empty migration with `bunx drizzle-kit generate --custom --name
search_fts`, paste the SQL in, then run
     `bun scripts/sync-d1-migrations.ts`.
2. **Test on dev:** `bun run db:migrate:dev` (the `misorter-dev` database),
   then exercise the dashboard with `bun dev`.
3. **Take a restore point:** `wrangler d1 time-travel info misorter` and save
   the bookmark. Also export a backup before adding FTS; afterwards, export
   no longer works.
4. **Migrate production before deploying code:** `bun run db:migrate:remote`,
   then `wrangler d1 migrations list DB --remote` to confirm. Both migrations
   are additive (new columns with defaults, new tables, triggers), so the
   deployed code keeps working against the new schema. That is what makes
   "migrate first, deploy second" safe.
5. **Deploy the code** that reads the new columns or tables (push to
   `master`).

**Now automated:** Workers Builds runs `bun run build:ci` (unit tests,
including `tests/api/migrations.test.ts`, then the build) and
`bun run deploy:ci` (apply pending migrations, deploy; the build log's
timestamp of the migration step is the restore point). Steps 3–5 happen on every push to `master`; see "Automated
migrations on deploy" in `DEPLOYMENT.md`. Steps 1–2 and 6 stay manual. 6. **Roll back if needed:** for code, roll back the Worker version in the
dashboard (old code ignores the new columns). For data,
`wrangler d1 time-travel restore misorter --bookmark=<saved>` (this
overwrites the database in place), or a reverse migration (`DROP TRIGGER`,
`DROP TABLE ItemSearch`, `ALTER TABLE Listing DROP COLUMN itemCount`, ...).

### Migration files used in the rehearsal

`20261206120000_listing_counters.sql`:

```sql
ALTER TABLE `Listing` ADD `itemCount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `Listing` ADD `visitCount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `Listing` SET
  `itemCount` = (SELECT count(*) FROM `Item` WHERE `Item`.`listingLabel` = `Listing`.`label`),
  `visitCount` = (SELECT count(*) FROM `Visit` WHERE `Visit`.`listingLabel` = `Listing`.`label`);--> statement-breakpoint
CREATE INDEX `Listing_empty_idx` ON `Listing` (`id`) WHERE `itemCount` = 0;--> statement-breakpoint
CREATE INDEX `Listing_unvisited_idx` ON `Listing` (`id`) WHERE `visitCount` = 0;
```

`20261206120100_search_fts.sql`:

```sql
CREATE VIRTUAL TABLE `ItemSearch` USING fts5(value, content='Item', content_rowid='id', tokenize='trigram');--> statement-breakpoint
CREATE VIRTUAL TABLE `ListingSearch` USING fts5(label, title, content='Listing', content_rowid='id', tokenize='trigram');--> statement-breakpoint
INSERT INTO `ItemSearch`(`ItemSearch`) VALUES ('rebuild');--> statement-breakpoint
INSERT INTO `ListingSearch`(`ListingSearch`) VALUES ('rebuild');--> statement-breakpoint
CREATE TRIGGER `Item_search_ai` AFTER INSERT ON `Item` BEGIN INSERT INTO `ItemSearch`(rowid, value) VALUES (new.id, new.value); END;--> statement-breakpoint
CREATE TRIGGER `Item_search_ad` AFTER DELETE ON `Item` BEGIN INSERT INTO `ItemSearch`(`ItemSearch`, rowid, value) VALUES ('delete', old.id, old.value); END;--> statement-breakpoint
CREATE TRIGGER `Listing_search_ai` AFTER INSERT ON `Listing` BEGIN INSERT INTO `ListingSearch`(rowid, label, title) VALUES (new.id, new.label, new.title); END;--> statement-breakpoint
CREATE TRIGGER `Listing_search_ad` AFTER DELETE ON `Listing` BEGIN INSERT INTO `ListingSearch`(`ListingSearch`, rowid, label, title) VALUES ('delete', old.id, old.label, old.title); END;--> statement-breakpoint
CREATE TRIGGER `Listing_search_au` AFTER UPDATE OF label, title ON `Listing` BEGIN INSERT INTO `ListingSearch`(`ListingSearch`, rowid, label, title) VALUES ('delete', old.id, old.label, old.title); INSERT INTO `ListingSearch`(rowid, label, title) VALUES (new.id, new.label, new.title); END;
```

## 6. Method and limitations

- Rows read: D1 `meta.rows_read` from a Worker binding on a local D1
  (Miniflare) restored from the 2026-12-06 production backup. Baselines match
  production exactly.
- Local timings: p50 of 7 runs, about 1 ms resolution; directional only.
- Payload and serialization: the real `getAllPaginated` handler and superjson
  run in Bun against the same backup (40 runs, p50). Bun's engine differs from
  the Workers runtime, so absolute times are indicative.
- Production latency: Workers logs; a single admin session in 7 days, so
  login-check and round-trip figures are estimates, not distributions.
- Not measured: Supabase `getUser()` breakdown, `getClaims()` latency,
  Time Travel behavior with FTS tables, and anything at much larger data
  sizes.

## 7. List creation: chunked inserts vs `json_each` (measured, rejected)

`listing.create` writes items in multi-row `INSERT ... RETURNING` statements of
50 rows (D1 allows 100 bound parameters per statement), all in one `db.batch`.
The alternative binds the whole item array as one JSON string:
`INSERT INTO Item (value, listingLabel) SELECT j.value, ?1 FROM json_each(?2) AS j ORDER BY j.key RETURNING id, value`
(2 statements at any size instead of 1 + ceil(n / 50)).

Measured 2026-12-08 against the remote `misorter-dev` D1 (primary, SJC) from a
`wrangler dev` Worker with a remote binding, using temporary copies of
`Listing`/`Item` with the same columns and indexes (dropped afterwards).
Alternating runs after 2 warm-up rounds; `d1 SQL` is the sum of
`meta.duration` over the batch; wall time includes the local machine's
round trip to D1, identical for both since each is one batch call.

| Items x chars  | Statements (chunked / json) | d1 SQL p50 ms (chunked / json) | Wall p50 ms (chunked / json) |
| -------------- | --------------------------: | -----------------------------: | ---------------------------: |
| 2 x 20         |                       2 / 2 |                    0.36 / 0.42 |                      83 / 84 |
| 50 x 20        |                       2 / 2 |                    0.56 / 0.59 |                      85 / 81 |
| 51 x 20        |                       3 / 2 |                    0.61 / 0.52 |                      85 / 85 |
| 200 x 20 (40)  |                       5 / 2 |                    1.21 / 0.95 |                      79 / 79 |
| 1000 x 20 (40) |                      21 / 2 |                    4.42 / 3.23 |                      99 / 91 |
| 1000 x 200     |                      21 / 2 |                    6.41 / 6.12 |                    155 / 141 |
| 1000 x 1000    |                      21 / 2 |                  12.57 / 12.51 |                    390 / 389 |

15 iterations per row unless marked (40). Verdict: **keep the chunked
inserts.** The best case saves ~1.2 ms of SQL time on a 1,000-item list and
nothing measurable near the 1 MiB limit; wall-time differences are within
run-to-run noise (p90 swings of 20-50 ms). It is not worth a less familiar
SQL path and a second way of encoding item text.

Both paths round-tripped quotes, newlines, tabs, emoji, astral characters,
backslashes, JSON-like text, duplicates, combining marks and U+2028 exactly.
Both also **corrupt lone surrogates** the same way: `"\uD800"` is stored as
three U+FFFD characters. The list-transfer schema accepts lone surrogates and
the create path only checks the row count, so such an item is silently
altered on save. This is pre-existing and independent of the insert method.
_Fixed in section 8:_ creation now normalizes each lone surrogate to one
U+FFFD before insert.

## 8. Fewer D1 round trips and result bytes (2026-12-09)

Branch `perf/d1-round-trips`. Every change keeps responses identical except
where noted. "D1 calls" counts lone statements plus batches (one round trip
each, ~60–70 ms from LAX per section 1).

Measured on a local D1 (Miniflare via `getPlatformProxy`) seeded with
deterministic synthetic data: 911 lists as in production (471 empty, the rest
20–66 items), 18,480 items (production has 30,413) and 4,101 visits. Rows read
are D1 `meta.rows_read` summed over a request; times are local p50 of 9 runs
(directional only). Production was not touched.

| Request                                   | Before: D1 calls / rows read / p50 | After: D1 calls / rows read / p50 | Change                                                      |
| ----------------------------------------- | ---------------------------------- | --------------------------------- | ----------------------------------------------------------- |
| Dashboard page 1                          | 1 / 2,327 / 16.4 ms                | 1 / 2,227 / 10.5 ms               | Items ride on the page rows; no page re-read                |
| Dashboard page 10 (offset 450)            | 1 / 3,011 / 14.0 ms                | 1 / 2,461 / 8.6 ms                | Same; the re-read walked the 450 skipped rows too           |
| Dashboard Has Items                       | 1 / 3,432 / 17.0 ms                | 1 / 3,288 / 8.4 ms                | Same                                                        |
| Dashboard search "love"                   | **2** / 6,490 / 19.7 ms            | **1** / 6,440 / 10.2 ms           | Items no longer need a second trip                          |
| Dashboard search "taylor item 3"          | **2** / 24,050 / 24.0 ms           | **1** / 24,000 / 12.3 ms          | Same                                                        |
| Dashboard search, no match                | 1 / 39,660                         | 1 / 39,660                        | Unchanged (count and page each scan items)                  |
| `listing.get`, KV miss, missing list      | **2** sequential                   | **1** without read replication    | `meta.served_by_primary === true` makes the miss final      |
| `listing.get`, KV miss, list found        | 1 (+1 background primary refill)   | 1 when the primary served it      | Refill is only needed when a replica answered               |
| `support.submit`, admitted                | **2** sequential                   | **1**                             | Limiter upsert + insert gated on `changes() = 1` in a batch |
| Rate-limited request (support or Twitch)  | 1 call, 1 row written              | 1 call, **0 rows written**        | Upsert `WHERE` skips the update once the window is full     |
| `listing.create`, 1,000 items × 1,000 ch. | 2,042 rows read, 1,024,084 B back  | 41 rows read, 64 B back           | No `RETURNING`; checked with `meta.changes`                 |

`listing.create` (15 runs after 2 warm-ups, local p50):

| Items × chars | Rows read (RETURNING / none) | Result bytes (RETURNING / none) | Batch p50 ms (RETURNING / none) |
| ------------- | ---------------------------: | ------------------------------: | ------------------------------: |
| 2 × 20        |                        8 / 3 |                         127 / 7 |                     1.10 / 1.10 |
| 50 × 20       |                      104 / 3 |                       2,146 / 7 |                     1.46 / 1.29 |
| 1000 × 20     |                   2,042 / 41 |                     43,084 / 64 |                     8.85 / 3.83 |
| 1000 × 1000   |                   2,042 / 41 |                  1,024,084 / 64 |                    15.97 / 5.81 |

Rows written are unchanged (8 / 104 / 2,023). `RETURNING` also counted toward
D1's billed rows read.

Decisions:

- **Dashboard items as a JSON projection, not a second query.** Each page row
  carries `json_group_array(json_object('id', id, 'value', value))` over its
  items in id order (the correlated subquery walks `Item_listingLabel_idx`).
  The batch is `[page, count]` for browsing and search alike. Rows read are
  equal or lower in every case measured; the JSON costs no extra bytes in the
  response. Measurement note: Drizzle runs a lone select through D1's `raw()`,
  which returns no `meta`, so the "before" search rows include the separate
  item query measured with `all()`.
- **`served_by_primary`: only an explicit `true` skips the confirmation.**
  `findList` is raw SQL through `db.run`, the Drizzle call that returns D1's
  `meta` (relational queries return rows only). Without read replication
  every read is the primary's, so a bad link costs one round trip instead of
  two; with replication, a replica miss is still confirmed on the primary.
- **Lone surrogates are normalized, not rejected.** The native JSON contract
  and the published JSON Schema accept them (only `\uD800`-style escapes can
  produce them; text files go through fatal or replacing UTF-8 decoding), so
  rejecting would change a published contract. The server replaces each with
  one U+FFFD before insert, so the response, built from the input, equals what
  is stored. Client and server still accept exactly the same drafts.
- **Rate limits move forward only.** `windowStart = max(old, new)`, and a
  request from an older window counts toward the current one. Once full, the
  upsert's `WHERE` skips the update: no row comes back (denied) and nothing
  is written. In `support.submit` the insert selects from the limiter row
  with `changes() = 1`, so a denied request saves nothing in the same batch.
  Verified on the local D1: a batch's statements share one connection, so
  `changes()` reports the upsert.

## 9. Featured lists as previews (2026-12-09)

Branch `perf/featured-previews`. The homepage dialog shows a 2-line preview
per list, but `getFeatured` read the pool key plus up to five full-list KV
keys and returned five complete lists. The pool (written by the cron and by
the request-time fallback) now holds each list's preview: title, item count
(the `Listing.itemCount` counter) and the first 6 items cut to 60 code points.

Measured on the local data set of section 8 (warm cache, 25 requests,
superjson-encoded response):

| Warm `getFeatured`   | Before                  | After                   |
| -------------------- | ----------------------- | ----------------------- |
| KV calls / keys read | 2 / 6                   | 1 / 1                   |
| D1 calls             | 0                       | 0                       |
| Response p50 (max)   | 4,474 B (7,232 B)       | 756 B (876 B)           |
| Response bound       | 5 full lists (≤ ~5 MiB) | 5 × (title + 6 × 60 ch) |
| Pool value in KV     | 5,603 B                 | 5,164 B                 |
| Local handler p50    | 8.6 ms                  | 2.2 ms                  |

The synthetic items are short (about 20 characters), so the response saving
grows with real list sizes. The ranking query reads the previews after the
pool is cut: at most 40 × 6 item rows more per cron run or cold request, in
exchange for no per-list reads on any request.

Decisions:

- **Versioned pool key** `featured:v2:candidates`. A value in any other shape
  is treated as a miss and re-ranked. Deletes (found or not) also drop the v1
  key `featured:candidates`, which an older Worker version may read and refill
  during a rollout.
- **The full list loads on demand** through the page's own `listing.get`
  query: prefetched on hover, focus or selection, awaited by "Try it now", and
  reused when the URL changes. The FEATURED visit is recorded only after the
  list loads. A failed load offers a retry; a list deleted since the pool was
  ranked (KV can lag a delete by about 60 s) is removed from the dialog with a
  notice; closing the dialog drops a late result.
- `getFeatured` no longer fills per-list KV entries; `listing.get` fills them
  when a list is opened.

## 10. Cache writes that race a change (2026-12-10)

KV has no conditional writes, so a slow write can land after a newer one.
Two races were open:

- **Deleted lists.** A list or featured-pool fill could read a list on the
  primary just before an admin deleted it, then land its put after both
  invalidation passes, serving the deleted list for up to 7 days (the pool:
  12 hours).
- **Notice schedule.** A cold fill or an earlier save could read schedule A
  and land its put after a later save or removal had published B (24-hour
  TTL, no cron).

Decision: **check after the put, on the primary.** Every list fill and pool
rebuild re-reads which of its lists still exist; every schedule write
re-reads the schedule. If the data changed, the writer drops its entry (after
waiting out KV's one-write-per-second limit for a key, with one retry) and
the next read refills it. Either the check runs after the change committed
and sees it, or the put finished before the commit, and the change's own
drops or publication land after it. The extra read is one indexed query per
fill (fills happen only on a miss), so warm reads are unchanged: still one KV
read and no D1.

Rejected: per-label tombstone keys checked on every read. They would double
the KV reads of every `listing.get` and `getFeatured` (the pool can only be
checked after it is read, a second round trip), and still be bounded by
the same propagation delay. A compare-before-put revision check stays racy
without compare-and-swap.

The notice TTL dropped from 24 hours to 1 hour, which bounds edits made
directly in the database and any check that failed. The list TTL stays at
7 days: the check, not the TTL, is what removes a stale fill.

Residual windows:

- **KV propagation.** A location that read an entry in the last 60 seconds
  (KV's read cache) can keep serving it after it is dropped centrally. The
  homepage handles a featured list that is gone by the time it is chosen.
- **Failed KV calls.** If both correcting deletes fail (or both invalidation
  passes), the stale entry lives until its TTL. Failures are logged.
- **Mixed versions.** A Worker version without the check (during a rollout)
  can still write a stale entry, and versions before the namespaced keys
  don't drop them. `bun run db:post-cutover` (DEPLOYMENT.md) finds and sweeps
  such entries and any orphaned rows.
