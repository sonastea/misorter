import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Applies the D1 migrations in the order Wrangler does (file name order) to a
// database that already holds data, so a migration that fails, or a backfill
// that computes the wrong values, fails the build before it reaches D1.
const migrationsDir = join(import.meta.dir, "../../migrations");
const migrations = readdirSync(migrationsDir)
  .filter((file) => file.endsWith(".sql"))
  .sort();

const apply = (db: Database, file: string) =>
  db.exec(readFileSync(join(migrationsDir, file), "utf8"));

test("every migration applies in order to an empty database", () => {
  const db = new Database(":memory:");
  for (const file of migrations) apply(db, file);
  expect(migrations.length).toBeGreaterThan(1);
});

test("the listing counters migration backfills existing data", () => {
  const counters = migrations.findIndex((f) =>
    f.endsWith("_listing_counters.sql")
  );
  expect(counters).toBeGreaterThan(0);

  // Data as it exists before the migration.
  const db = new Database(":memory:");
  for (const file of migrations.slice(0, counters)) apply(db, file);
  const insertList = db.query(
    "INSERT INTO Listing (label, title) VALUES (?, ?)"
  );
  const insertItem = db.query(
    "INSERT INTO Item (value, listingLabel) VALUES (?, ?)"
  );
  const insertVisit = db.query("INSERT INTO Visit (listingLabel) VALUES (?)");
  for (const [label, itemCount, visitCount] of [
    ["full", 3, 2],
    ["empty", 0, 1],
    ["unvisited", 1, 0],
  ] as const) {
    insertList.run(label, label);
    for (let i = 0; i < itemCount; i++) insertItem.run(`${label} ${i}`, label);
    for (let i = 0; i < visitCount; i++) insertVisit.run(label);
  }

  for (const file of migrations.slice(counters)) apply(db, file);

  expect(
    db
      .query("SELECT label, itemCount, visitCount FROM Listing ORDER BY id")
      .all()
  ).toEqual([
    { label: "full", itemCount: 3, visitCount: 2 },
    { label: "empty", itemCount: 0, visitCount: 1 },
    { label: "unvisited", itemCount: 1, visitCount: 0 },
  ]);

  // The Empty filter is answered from the partial index, not a table scan.
  const plan = db
    .query(
      'EXPLAIN QUERY PLAN SELECT count(*) FROM "Listing" WHERE "Listing"."itemCount" = ?'
    )
    .all(0) as { detail: string }[];
  expect(plan.map(({ detail }) => detail).join(" ")).toContain(
    "Listing_empty_idx"
  );

  // Rows written by code that predates the columns still get valid defaults.
  insertList.run("later", "later");
  expect(
    db
      .query("SELECT itemCount, visitCount FROM Listing WHERE label = 'later'")
      .get()
  ).toEqual({ itemCount: 0, visitCount: 0 });
});

test("the orphan cleanup migration drops only rows whose list is gone", () => {
  const cleanup = migrations.findIndex((f) =>
    f.endsWith("_drop_orphan_rows.sql")
  );
  expect(cleanup).toBeGreaterThan(0);

  const db = new Database(":memory:");
  for (const file of migrations.slice(0, cleanup)) apply(db, file);
  db.query("INSERT INTO Listing (label, title) VALUES ('kept', 'Kept')").run();
  for (const label of ["kept", "gone", "kept", "gone"]) {
    db.query("INSERT INTO Item (value, listingLabel) VALUES (?, ?)").run(
      label,
      label
    );
    db.query("INSERT INTO Visit (listingLabel) VALUES (?)").run(label);
  }

  for (const file of migrations.slice(cleanup)) apply(db, file);

  expect(
    db
      .query(
        "SELECT 'item' AS kind, listingLabel FROM Item UNION ALL SELECT 'visit', listingLabel FROM Visit"
      )
      .all()
  ).toEqual([
    { kind: "item", listingLabel: "kept" },
    { kind: "item", listingLabel: "kept" },
    { kind: "visit", listingLabel: "kept" },
    { kind: "visit", listingLabel: "kept" },
  ]);
});
