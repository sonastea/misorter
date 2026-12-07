# Database performance: options that need a schema migration

Status: proposal, not implemented. Written 2026-12-06 after the query-only
optimizations in `perf/lighter-cron` and `perf/admin-queries` (featured ranking
and admin list pages in index order). Everything below needs a D1 migration.

## Summary

| #   | Change                                            | Who benefits             | Rows read (measured)                                                              | Cost                                                                                | Recommendation                               |
| --- | ------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------- |
| 1   | Full-text search index (FTS5 trigram)             | Admin search             | Rare words ~64,000 → under 50; common words 2–8× fewer                            | +1.8 MB (+65% DB size), +32% rows written per new list, breaks `wrangler d1 export` | Only if admin search becomes a real use case |
| 2   | Item and visit counters on `Listing`              | Admin filters and counts | Empty filter 1,822 → 1; other counts about 2× fewer; per-page visit query removed | ~16 KB, no extra writes if updated in existing statements                           | Best value if you want a faster dashboard    |
| 3   | One-row totals table                              | Admin total count        | 911 → 1 (expected, not measured)                                                  | One extra row write per create/delete                                               | Low value at this size                       |
| —   | Covering index on `Item(listingLabel, id, value)` | Item lookups             | No change (3,240 → 3,240)                                                         | +1.3 MB                                                                             | **Not recommended**                          |

None of these affect visitors. Public reads (homepage, shared lists) are served
from KV, and `listing.get` already reads only the list's items plus 2 rows.
Every option here speeds up the admin dashboard, which ran about 35 times in
the last week. On Workers Paid, the D1 cost of the current queries is
effectively zero, so these are about dashboard speed and future growth, not
billing.

## How this was measured

- Data: production backup from 2026-12-06 (911 lists, 30,413 items, 4,280
  visits) loaded into a local D1 (Miniflare). Each candidate was applied there.
  Production was only read, never changed.
- Rows read come from D1's `meta.rows_read` through a Worker binding. The local
  copy reproduces production's numbers exactly for every baseline query (for
  example 3,240 rows for a 50-list item page and 20,091 for a "love" search
  count), so before and after are comparable.
- Timings are p50 of 7 runs locally. Local timing has about 1 ms resolution, so
  treat timings as directional; rows read is the reliable metric. Production
  timings quoted below come from earlier single runs.
- "Expected" marks numbers that were reasoned, not measured.

## 1. Full-text search with FTS5 (trigram)

**Problem.** Admin search uses `LIKE '%term%'` on titles, labels and every item
value. No index can serve a leading-wildcard `LIKE`, so each search scans all
30,413 items, once for the page and again for the total count. In production a
search for a missing word reads about 64,000 rows and takes about 12 ms per
query. The cost grows linearly with the number of items.

**Change.** Add external-content FTS5 tables with the `trigram` tokenizer,
which indexes every 3-character substring and serves substring matches
directly. D1 supports this (verified on the local D1 runtime).

```sql
CREATE VIRTUAL TABLE ItemSearch USING fts5(
  value, content='Item', content_rowid='id', tokenize='trigram');
CREATE VIRTUAL TABLE ListingSearch USING fts5(
  label, title, content='Listing', content_rowid='id', tokenize='trigram');
INSERT INTO ItemSearch(ItemSearch) VALUES ('rebuild');
INSERT INTO ListingSearch(ListingSearch) VALUES ('rebuild');

-- Keep the index in sync. Lists and items are never edited, only created and
-- deleted; the Listing update trigger fires only for label/title changes, so
-- the per-visit updatedAt write is unaffected.
CREATE TRIGGER Item_search_ai AFTER INSERT ON Item BEGIN
  INSERT INTO ItemSearch(rowid, value) VALUES (new.id, new.value); END;
CREATE TRIGGER Item_search_ad AFTER DELETE ON Item BEGIN
  INSERT INTO ItemSearch(ItemSearch, rowid, value)
  VALUES ('delete', old.id, old.value); END;
CREATE TRIGGER Listing_search_ai AFTER INSERT ON Listing BEGIN
  INSERT INTO ListingSearch(rowid, label, title)
  VALUES (new.id, new.label, new.title); END;
CREATE TRIGGER Listing_search_ad AFTER DELETE ON Listing BEGIN
  INSERT INTO ListingSearch(ListingSearch, rowid, label, title)
  VALUES ('delete', old.id, old.label, old.title); END;
CREATE TRIGGER Listing_search_au AFTER UPDATE OF label, title ON Listing BEGIN
  INSERT INTO ListingSearch(ListingSearch, rowid, label, title)
  VALUES ('delete', old.id, old.label, old.title);
  INSERT INTO ListingSearch(rowid, label, title)
  VALUES (new.id, new.label, new.title); END;
```

Query shape (the page and the count share the `m` CTE):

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
-- ?1 is the term as a quoted phrase: "love" (inner quotes doubled)
```

**Measured (page + count, rows read).** All five terms returned exactly the
same lists as the current `LIKE` search.

| Term              | Matching lists | Before | After | Change         |
| ----------------- | -------------- | ------ | ----- | -------------- |
| `zzqx` (no match) | 0              | 64,468 | 4     | ~16,000× fewer |
| `kara kara`       | 3              | 64,420 | 33    | ~1,950×        |
| `Taylor`          | 4              | 64,374 | 44    | ~1,460×        |
| `love`            | 259            | 24,981 | 3,079 | 8×             |
| `the`             | 346            | 18,935 | 9,540 | 2×             |

Local p50 for the page plus count went from 4–10 ms to 0–2 ms. Cost now scales
with the number of matches instead of the total number of items, so searches
stay fast as the database grows.

**Costs and caveats.**

- **Backups.** D1's docs state that export is not supported for databases with
  virtual tables. With FTS in place, `wrangler d1 export` (and any scheduled
  R2/S3 backup built on it) would stop working unless the FTS tables are
  dropped before each export and rebuilt after. Time Travel is unaffected as
  far as the docs say, but that wasn't tested. **This is the main reason not
  to do this now.**
- Storage: 2.74 MB → 4.53 MB (+65%).
- Writes: creating a 33-item list writes 139 rows instead of 105 (+32%).
  Recording a visit is unchanged (5 rows).
- Terms shorter than 3 characters can't use a trigram index; keep the current
  `LIKE` path for those.
- Case folding: trigram matching is case-insensitive for all scripts, while
  SQLite `LIKE` only ignores case for ASCII. Results can differ for non-ASCII
  text (for example `É` vs `é`). The equivalence checks above were ASCII terms.
- `ESCAPE` isn't supported in FTS queries; quote the term as a phrase instead.

## 2. Item and visit counters on `Listing`

**Problem.** Every dashboard page runs a separate grouped query for visit
counts (264 rows per page). The Has Items, Empty and Visited filters probe
`Item` or `Visit` once per list (1,822 / 1,822 / 1,647 rows for their counts),
and the Empty filter page reads every list to find none.

**Change.**

```sql
ALTER TABLE Listing ADD COLUMN itemCount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE Listing ADD COLUMN visitCount INTEGER NOT NULL DEFAULT 0;
UPDATE Listing SET
  itemCount  = (SELECT count(*) FROM Item  WHERE Item.listingLabel  = Listing.label),
  visitCount = (SELECT count(*) FROM Visit WHERE Visit.listingLabel = Listing.label);
CREATE INDEX Listing_empty_idx     ON Listing(id) WHERE itemCount = 0;
CREATE INDEX Listing_unvisited_idx ON Listing(id) WHERE visitCount = 0;
```

Keep them current in the statements that already run, so no extra rows are
written:

- `listing.create`: set `itemCount` in the `Listing` insert (the item count is
  known up front).
- `updateListingVisited`: add `visitCount = visitCount + 1` to the existing
  `UPDATE Listing SET updatedAt = ...`. Measured: still 5 rows written per
  visit.

Avoid triggers on `Item` for this: they would rewrite the `Listing` row once
per inserted item (about +33 writes per new list).

**Measured.**

| Query                                                 | Before        | After             |
| ----------------------------------------------------- | ------------- | ----------------- |
| Empty filter: count                                   | 1,822         | 1 (partial index) |
| Empty filter: page                                    | 1,823         | 1                 |
| Has Items count (`total − empty`)                     | 1,822         | 912               |
| Visited count (`total − unvisited`)                   | 1,647         | 1,086             |
| Visit counts per page                                 | 264           | 0 (query removed) |
| Has Items / Visited count without the partial indexes | 1,822 / 1,647 | 911 / 911         |

Storage: +16 KB. The one-time backfill writes 911 rows.

**Risk.** Counters can drift if rows are ever written outside the app, for
example manual SQL in Drizzle Studio. Keep a one-line repair query
(the `UPDATE` above) in `DEPLOYMENT.md`.

## 3. One-row totals table (optional)

`count(*)` of all lists reads 911 rows on every dashboard load (0.37 ms in
production). A `ListingStats(total)` row, incremented in `listing.create` and
decremented in the delete mutations, would make it 1 row read (expected, not
measured). Combined with option 2, Has Items and Visited counts would read 2
and about 176 rows. At 911 lists the absolute saving is small; this becomes
worthwhile only if the table grows by orders of magnitude.

## Evaluated and rejected

- **Covering index `Item(listingLabel, id, value)`.** Measured no change in
  rows read (3,240 for a 50-list page, 563 for the largest list) and no timing
  change, for +1.3 MB. D1 doesn't count the table lookups it would skip.
- **Index on `Listing(createdAt)`.** Not needed: list pages now order by `id`,
  which is the same order (already shipped).
- **Integer foreign keys (`Item.listingId` instead of the 16-character
  label).** Would shrink indexes, but it is a large data migration touching
  every item and visit, and wasn't measured. Not worth it at this size.

## Suggested order, if any

1. Option 2 (counters), if dashboard filters feel slow. Low risk, no extra
   writes.
2. Option 1 (FTS), only after the backup plan accounts for virtual tables, or
   if search ever moves to the public site.
3. Option 3 only at much larger scale.
