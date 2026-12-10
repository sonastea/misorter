import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ORPHAN_COUNT_SQL,
  ORPHAN_SWEEP_FILE,
  existingLabelsSql,
  labelOfListKey,
  staleListKeys,
} from "../../scripts/post-cutover-check";

const migrationsDir = join(import.meta.dir, "../../migrations");

const database = () => {
  const sqlite = new Database(":memory:");
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
  sqlite.exec(`
    INSERT INTO Listing (label, title) VALUES ('Live000000000000', 'Live');
    INSERT INTO Item (value, listingLabel) VALUES ('a', 'Live000000000000'), ('x', 'Gone000000000000');
    INSERT INTO Visit (listingLabel) VALUES ('Live000000000000'), ('Gone000000000000'), ('Gone000000000000');
  `);
  return sqlite;
};

test("the check counts orphans and the sweep removes only them, idempotently", () => {
  const sqlite = database();
  expect(sqlite.query(ORPHAN_COUNT_SQL).get()).toEqual({ items: 1, visits: 2 });
  // The cleanup migration, run again by --sweep.
  const sweep = readFileSync(ORPHAN_SWEEP_FILE, "utf8");
  sqlite.exec(sweep);
  sqlite.exec(sweep);
  expect(sqlite.query(ORPHAN_COUNT_SQL).get()).toEqual({ items: 0, visits: 0 });
  expect(
    sqlite
      .query(
        "SELECT listingLabel FROM Item UNION ALL SELECT listingLabel FROM Visit"
      )
      .all()
  ).toEqual([
    { listingLabel: "Live000000000000" },
    { listingLabel: "Live000000000000" },
  ]);
});

test("stale list keys are those of deleted lists, in either key format", () => {
  const sqlite = database();
  const keys = [
    "list:v1:Live000000000000",
    "list:v1:Gone000000000000",
    "Gone000000000000",
    "featured:v2:candidates",
    "notice:schedule",
    "list:v1:short",
  ];
  const labels = [
    ...new Set(keys.map(labelOfListKey).filter((l) => l !== null)),
  ];
  expect(labels).toEqual(["Live000000000000", "Gone000000000000"]);
  const existing = new Set(
    (sqlite.query(existingLabelsSql(labels)).all() as { label: string }[]).map(
      ({ label }) => label
    )
  );
  expect(staleListKeys(keys, existing)).toEqual([
    "list:v1:Gone000000000000",
    "Gone000000000000",
  ]);
});

test("only list labels are ever put into the existence query", () => {
  expect(() => existingLabelsSql(["x' OR 1=1 --"])).toThrow();
});
