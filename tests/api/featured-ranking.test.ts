import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DbClient } from "../../src/db/client";
import * as schema from "../../src/db/schema";

// Runs the real ranking SQL against SQLite built from the D1 migrations, so
// the query, its ordering and the INDEXED BY index name are checked against
// the actual schema rather than a mock.
const { queryFeaturedCandidates } =
  await import("../../src/backend/router/listing");

const migrationsDir = join(import.meta.dir, "../../migrations");
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2030, 0, 10);

let sqlite: Database;
let db: DbClient;

const addList = (label: string, id?: number) =>
  sqlite
    .query(
      "INSERT INTO Listing (id, label, title, createdAt, updatedAt) VALUES (?, ?, ?, 0, 0)"
    )
    .run(id ?? null, label, `Title ${label}`);
const visit = (label: string, daysAgo: number, times = 1) => {
  for (let i = 0; i < times; i++)
    sqlite
      .query("INSERT INTO Visit (listingLabel, createdAt) VALUES (?, ?)")
      .run(label, NOW - daysAgo * DAY);
};
// "" sorts before every label, so the filler walks label order from the top.
const rank = async (fillerStart = "") =>
  (await queryFeaturedCandidates(db, NOW, fillerStart)).map(
    ({ label }) => label
  );

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
  // The query only uses `db.all(sql)`, which bun-sqlite answers with the
  // same row objects as D1.
  db = drizzle({
    client: sqlite,
    relations: schema.relations,
  }) as unknown as DbClient;
});

test("recently visited lists come first, most visits first, then by label", async () => {
  for (const label of ["a", "b", "c", "d", "e"]) addList(label);
  visit("d", 1, 3);
  visit("b", 2, 1);
  visit("e", 4, 1);

  expect(await rank()).toEqual(["d", "b", "e", "a", "c"]);
});

test("visits older than five days do not count", async () => {
  for (const label of ["a", "b", "c"]) addList(label);
  visit("c", 6, 10);
  visit("b", 1);

  expect(await rank()).toEqual(["b", "a", "c"]);
});

test("the pool holds 40 distinct lists and fills unvisited ones in label order", async () => {
  const labels = Array.from(
    { length: 60 },
    (_, i) => `L${String(i).padStart(2, "0")}`
  );
  labels.forEach((label, i) => addList(label, 1000 - i));
  visit("L50", 0, 2);
  visit("L07", 0, 1);

  const ranked = await rank();
  expect(ranked).toHaveLength(40);
  expect(new Set(ranked).size).toBe(40);
  expect(ranked.slice(0, 2)).toEqual(["L50", "L07"]);
  // Filler skips the visited lists and keeps label order.
  expect(ranked.slice(2, 5)).toEqual(["L00", "L01", "L02"]);
  expect(ranked).not.toContain("L45");
});

test("each pooled list carries a bounded preview of its first items", async () => {
  sqlite
    .query(
      "INSERT INTO Listing (id, label, title, createdAt, updatedAt, itemCount) VALUES (7, 'x', 'Seven', 0, 0, 9)"
    )
    .run();
  const values = [
    "short",
    "y".repeat(60), // exactly the limit: kept whole
    "z".repeat(61), // one over: cut
    "😀".repeat(70), // astral characters count as one each
    `${"w".repeat(59)} tail`, // a cut never ends in a space
    "six",
    "seven",
    "eight",
    "nine",
  ];
  for (const value of values)
    sqlite
      .query("INSERT INTO Item (value, listingLabel) VALUES (?, 'x')")
      .run(value);
  addList("empty");
  visit("x", 0);

  expect(await queryFeaturedCandidates(db, NOW, "")).toEqual([
    {
      label: "x",
      title: "Seven",
      itemCount: 9,
      preview: [
        "short",
        "y".repeat(60),
        `${"z".repeat(60)}…`,
        `${"😀".repeat(60)}…`,
        `${"w".repeat(59)}…`,
        "six",
      ],
    },
    { label: "empty", title: "Title empty", itemCount: 0, preview: [] },
  ]);
});

test("with no lists the pool is empty", async () => {
  expect(await rank()).toEqual([]);
});

test("visits left by deleted lists never take a slot in the pool", async () => {
  const labels = Array.from(
    { length: 45 },
    (_, i) => `L${String(i).padStart(2, "0")}`
  );
  labels.forEach((label) => addList(label));
  visit("L44", 0, 1);
  visit("L43", 0, 1);
  // More, busier, recently visited labels than the pool holds, none of which
  // exist any more.
  for (let i = 0; i < 45; i++) visit(`gone${i}`, 0, 5);

  const ranked = await rank();
  expect(ranked).toHaveLength(40);
  expect(ranked.slice(0, 2)).toEqual(["L43", "L44"]);
  expect(ranked.some((label) => label.startsWith("gone"))).toBe(false);
});

test("the filler starts at the given label and wraps past the last one", async () => {
  const labels = Array.from(
    { length: 60 },
    (_, i) => `L${String(i).padStart(2, "0")}`
  );
  labels.forEach((label) => addList(label));
  visit("L30", 0, 2);

  const ranked = await rank("L50");
  expect(ranked).toHaveLength(40);
  expect(new Set(ranked).size).toBe(40);
  // Visited lists keep the top spots wherever the filler starts.
  expect(ranked[0]).toBe("L30");
  // L50..L59, then wrap to L00.. (skipping the visited L30).
  expect(ranked.slice(1, 12)).toEqual([...labels.slice(50), "L00"]);
  expect(ranked.at(-1)).toBe("L28");
});

test("a start past every label wraps to the beginning", async () => {
  for (const label of ["a", "b", "c"]) addList(label);
  expect(await rank("zzzz")).toEqual(["a", "b", "c"]);
});

test("by default the filler starts at a random label", async () => {
  // Real-shaped labels, so a random pivot lands among them.
  const alphabet =
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  for (let i = 0; i < 200; i++) {
    let label = "";
    for (let j = 0; j < 16; j++)
      label += alphabet[Math.floor(Math.random() * alphabet.length)];
    addList(label);
  }
  const runs = new Set<string>();
  for (let i = 0; i < 5; i++)
    runs.add(
      (await queryFeaturedCandidates(db, NOW)).map(({ label }) => label).join()
    );
  expect(runs.size).toBeGreaterThan(1);
});
