import { Database } from "bun:sqlite";
import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as schema from "../../src/db/schema";

// Runs the real listing router against SQLite built from the D1 migrations,
// so ordering, filters and item grouping are checked on real query plans.
// Only auth and KV are mocked.
const migrationsDir = join(import.meta.dir, "../../migrations");
let sqlite: Database;
let db: ReturnType<typeof drizzle<typeof schema.relations>>;
const batches: number[] = [];
const background: Promise<unknown>[] = [];

mock.module("../../src/db/client", () => ({
  getDb: () => db,
  getReadDb: () => db,
}));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async () => null,
    getMany: async (keys: string[]) => keys.map(() => null),
    set: async () => {},
    del: async () => {},
  }),
}));
// Signed in through the localhost dev sign-in (see src/backend/auth.ts), so
// the real session check runs without mocking any module.
process.env.ACCESS_DEV_EMAIL = "admin@localhost";

const { listingRouter } = await import("../../src/backend/router/listing");
// A fresh request per call, as in production: the session check is cached
// per request.
const caller = () =>
  listingRouter.createCaller({
    req: new Request("http://localhost/admin/trpc"),
    resHeaders: new Headers(),
    waitUntil: (promise) => {
      background.push(promise);
    },
  });

const addList = (
  id: number,
  label: string,
  title: string,
  values: string[],
  visitCount = 0
) => {
  // Counters are written the way the app writes them: itemCount with the
  // list, visitCount with each visit.
  sqlite
    .query(
      "INSERT INTO Listing (id, label, title, createdAt, updatedAt, itemCount) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .run(id, label, title, id * 1000, id * 1000, values.length);
  for (const value of values)
    sqlite
      .query("INSERT INTO Item (value, listingLabel) VALUES (?, ?)")
      .run(value, label);
  for (let i = 0; i < visitCount; i++) {
    sqlite.query("INSERT INTO Visit (listingLabel) VALUES (?)").run(label);
    sqlite
      .query("UPDATE Listing SET visitCount = visitCount + 1 WHERE label = ?")
      .run(label);
  }
};

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
  db = drizzle({ client: sqlite, relations: schema.relations });
  // Drizzle's Bun SQLite driver has no batch(); D1's runs the statements in
  // order in one round trip, which this mirrors (minus the transaction).
  batches.length = 0;
  background.length = 0;
  Object.assign(db, {
    batch: async (queries: PromiseLike<unknown>[]) => {
      batches.push(queries.length);
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    },
  });

  addList(1, "alpha", "Oldest", ["a1", "a2"], 2);
  addList(2, "bravo", "Empty one", []);
  addList(3, "charlie", "Songs I love", ["c1"], 1);
  // Interleave item ids across lists so per-list order is really tested.
  sqlite
    .query("INSERT INTO Item (value, listingLabel) VALUES ('a3', 'alpha')")
    .run();
  sqlite.query("UPDATE Listing SET itemCount = 3 WHERE label = 'alpha'").run();
  addList(4, "delta", "Newest", ["love song", "d2"]);
});

const labels = (result: { listings: { label: string }[] }) =>
  result.listings.map(({ label }) => label);

test("lists come newest first with items grouped per list in insertion order", async () => {
  const result = await caller().getAllPaginated({ limit: 10 });
  expect(labels(result)).toEqual(["delta", "charlie", "bravo", "alpha"]);
  expect(result.totalCount).toBe(4);

  const alpha = result.listings.find(({ label }) => label === "alpha")!;
  expect(alpha.items.map(({ value }) => value)).toEqual(["a1", "a2", "a3"]);
  expect(alpha.itemCount).toBe(3);
  expect(alpha.visitCount).toBe(2);
  expect(alpha.createdAt).toEqual(new Date(1000));
  const bravo = result.listings.find(({ label }) => label === "bravo")!;
  expect(bravo).toMatchObject({ items: [], itemCount: 0, visitCount: 0 });
});

test("offset pagination keeps the newest-first order across pages", async () => {
  const first = await caller().getAllPaginated({ limit: 2, offset: 0 });
  const second = await caller().getAllPaginated({ limit: 2, offset: 2 });
  expect(labels(first)).toEqual(["delta", "charlie"]);
  expect(labels(second)).toEqual(["bravo", "alpha"]);
  expect(second.totalCount).toBe(4);
});

test("filters keep the order and count only matching lists", async () => {
  const hasItems = await caller().getAllPaginated({ filter: "has-items" });
  expect(labels(hasItems)).toEqual(["delta", "charlie", "alpha"]);
  expect(hasItems.totalCount).toBe(3);

  const empty = await caller().getAllPaginated({ filter: "empty" });
  expect(labels(empty)).toEqual(["bravo"]);

  const visited = await caller().getAllPaginated({ filter: "visited" });
  expect(labels(visited)).toEqual(["charlie", "alpha"]);
  expect(visited.totalCount).toBe(2);
});

test("browsing uses one batch; search fetches items in a second trip", async () => {
  await caller().getAllPaginated({ filter: "has-items" });
  expect(batches).toEqual([3]); // page, count and items together
  batches.length = 0;
  const love = await caller().getAllPaginated({ query: "love" });
  expect(batches).toEqual([2]); // page and count; items follow separately
  expect(love.listings[0].items.map(({ value }) => value)).toEqual([
    "love song",
    "d2",
  ]);
});

test("search matches labels, titles and item values, newest first", async () => {
  const love = await caller().getAllPaginated({ query: "love" });
  expect(labels(love)).toEqual(["delta", "charlie"]);
  expect(love.totalCount).toBe(2);

  const byLabel = await caller().getAllPaginated({ query: "ALPH" });
  expect(labels(byLabel)).toEqual(["alpha"]);
});

test("featured lists missing from KV load items per list in insertion order", async () => {
  const featured = await caller().getFeatured();
  const alpha = featured.find(({ label }) => label === "alpha");
  expect(alpha?.items).toEqual([
    { value: "a1" },
    { value: "a2" },
    { value: "a3" },
  ]);
  expect(featured[0].label).toBe("alpha"); // most visited first
});

const childCounts = () =>
  sqlite
    .query(
      `SELECT
        (SELECT count(*) FROM Item WHERE listingLabel = ?1) AS items,
        (SELECT count(*) FROM Visit WHERE listingLabel = ?1) AS visits`
    )
    .all("alpha")[0];

test("deleting a list deletes its items and visits in the same batch", async () => {
  expect(childCounts()).toEqual({ items: 3, visits: 2 });
  await expect(caller().delete({ label: "alpha" })).resolves.toMatchObject({
    success: true,
  });
  expect(batches).toEqual([3]); // items, visits and the list together
  expect(childCounts()).toEqual({ items: 0, visits: 0 });
  // Other lists keep theirs.
  const charlie = await caller().getAllPaginated({ query: "charlie" });
  expect(charlie.listings[0].items).toEqual([
    expect.objectContaining({ value: "c1" }),
  ]);
});

test("bulk deletes remove children of every deleted list and clear orphans", async () => {
  // Rows orphaned by a delete that predates the cascade.
  sqlite
    .query("INSERT INTO Item (value, listingLabel) VALUES ('x', 'gone')")
    .run();
  const result = await caller().deleteMany({
    labels: ["alpha", "charlie", "gone"],
  });
  expect(result).toEqual({ success: true, deletedCount: 2, notFoundCount: 1 });
  const left = sqlite
    .query(
      "SELECT listingLabel, count(*) AS n FROM Item GROUP BY listingLabel UNION ALL SELECT 'visits:' || listingLabel, count(*) FROM Visit GROUP BY listingLabel"
    )
    .all();
  expect(left).toEqual([{ listingLabel: "delta", n: 2 }]);
});

test("a visit is recorded only while its list exists", async () => {
  const visitRows = () =>
    sqlite.query("SELECT listingLabel, source FROM Visit WHERE id > 3").all();
  await caller().createVisit({ label: "delta", source: "URL" });
  await caller().createVisit({ label: "missing", source: "FEATURED" });
  await Promise.all(background);
  expect(batches).toEqual([2, 2]);
  expect(visitRows()).toEqual([{ listingLabel: "delta", source: "URL" }]);
  const counts = sqlite
    .query("SELECT label, visitCount FROM Listing WHERE label = 'delta'")
    .all();
  expect(counts).toEqual([{ label: "delta", visitCount: 1 }]);
});
