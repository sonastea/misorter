import type { RateLimit } from "@cloudflare/workers-types/index.ts";
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as schema from "../../src/db/schema";
import { setBindings } from "../../src/utils/bindings";

// Runs the real listing router against SQLite built from the D1 migrations,
// so ordering, filters and item grouping are checked on real query plans.
const migrationsDir = join(import.meta.dir, "../../migrations");
let sqlite: Database;
let db: ReturnType<typeof drizzle<typeof schema.relations>>;
const batches: number[] = [];
// Statements run outside a batch: each one is a D1 round trip of its own.
let loneQueries = 0;
let inBatch = false;
const background: Promise<unknown>[] = [];
const deletedKeys: string[][] = [];
const setCalls: { key: string; value: unknown; metadata?: unknown }[] = [];
// What `set` wrote, for getWithMetadata. `get` stays a miss, so reads always
// reach D1 here.
const stored = new Map<string, { value: unknown; metadata: unknown }>();
const getDb = mock(() => db);
const limitVisit = mock<RateLimit["limit"]>(async () => ({ success: true }));

mock.module("../../src/db/client", () => ({
  getDb,
  getReadDb: () => db,
}));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async () => null,
    set: async (
      key: string,
      value: unknown,
      _ttl: number,
      metadata?: unknown
    ) => {
      setCalls.push({ key, value, metadata });
      stored.set(key, { value, metadata: metadata ?? null });
    },
    getWithMetadata: async (key: string) =>
      stored.get(key) ?? { value: null, metadata: null },
    del: async (...keys: string[]) => {
      deletedKeys.push(keys);
    },
  }),
}));
// Waits (the second invalidation pass) are instant here.
mock.module("../../src/utils/delay", () => ({ delay: async () => {} }));
// Signed in through the localhost dev sign-in (see src/backend/auth.ts), so
// the real session check runs without mocking any module.
process.env.ACCESS_DEV_EMAIL = "admin@localhost";

const { listingRouter, listCacheKey, FEATURED_CANDIDATES_KEY } =
  await import("../../src/backend/router/listing");
// A fresh request per call, as in production: the session check is cached
// per request.
const caller = (url = "http://localhost/admin/trpc", headers?: HeadersInit) =>
  listingRouter.createCaller({
    req: new Request(url, { headers }),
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
  setBindings({ LIST_VISIT_LIMIT: { limit: limitVisit } });
  limitVisit.mockClear();
  getDb.mockClear();
  sqlite = new Database(":memory:");
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
  db = drizzle({
    client: sqlite,
    relations: schema.relations,
    logger: {
      logQuery: () => {
        if (!inBatch) loneQueries++;
      },
    },
  });
  // Drizzle's Bun SQLite driver has no batch(); D1's runs the statements in
  // order in one round trip, which this mirrors (minus the transaction).
  batches.length = 0;
  background.length = 0;
  deletedKeys.length = 0;
  setCalls.length = 0;
  stored.clear();
  Object.assign(db, {
    batch: async (queries: PromiseLike<unknown>[]) => {
      batches.push(queries.length);
      inBatch = true;
      try {
        const results: unknown[] = [];
        for (const query of queries) results.push(await query);
        return results;
      } finally {
        inBatch = false;
      }
    },
  });

  addList(1, "alpha00000000000", "Oldest", ["a1", "a2"], 2);
  addList(2, "bravo00000000000", "Empty one", []);
  addList(3, "charlie000000000", "Songs I love", ["c1"], 1);
  // Interleave item ids across lists so per-list order is really tested.
  sqlite
    .query(
      "INSERT INTO Item (value, listingLabel) VALUES ('a3', 'alpha00000000000')"
    )
    .run();
  sqlite
    .query("UPDATE Listing SET itemCount = 3 WHERE label = 'alpha00000000000'")
    .run();
  addList(4, "delta00000000000", "Newest", ["love song", "d2"]);
});

afterEach(() => setBindings({}));

const labels = (result: { listings: { label: string }[] }) =>
  result.listings.map(({ label }) => label);

test("lists come newest first with items grouped per list in insertion order", async () => {
  const result = await caller().getAllPaginated({ limit: 10 });
  expect(labels(result)).toEqual([
    "delta00000000000",
    "charlie000000000",
    "bravo00000000000",
    "alpha00000000000",
  ]);
  expect(result.totalCount).toBe(4);

  const alpha = result.listings.find(
    ({ label }) => label === "alpha00000000000"
  )!;
  expect(alpha.items.map(({ value }) => value)).toEqual(["a1", "a2", "a3"]);
  expect(alpha.itemCount).toBe(3);
  expect(alpha.visitCount).toBe(2);
  expect(alpha.createdAt).toEqual(new Date(1000));
  const bravo = result.listings.find(
    ({ label }) => label === "bravo00000000000"
  )!;
  expect(bravo).toMatchObject({ items: [], itemCount: 0, visitCount: 0 });
});

test("offset pagination keeps the newest-first order across pages", async () => {
  const first = await caller().getAllPaginated({ limit: 2, offset: 0 });
  const second = await caller().getAllPaginated({ limit: 2, offset: 2 });
  expect(labels(first)).toEqual(["delta00000000000", "charlie000000000"]);
  expect(labels(second)).toEqual(["bravo00000000000", "alpha00000000000"]);
  expect(second.totalCount).toBe(4);
});

test("filters keep the order and count only matching lists", async () => {
  const hasItems = await caller().getAllPaginated({ filter: "has-items" });
  expect(labels(hasItems)).toEqual([
    "delta00000000000",
    "charlie000000000",
    "alpha00000000000",
  ]);
  expect(hasItems.totalCount).toBe(3);

  const empty = await caller().getAllPaginated({ filter: "empty" });
  expect(labels(empty)).toEqual(["bravo00000000000"]);

  const visited = await caller().getAllPaginated({ filter: "visited" });
  expect(labels(visited)).toEqual(["charlie000000000", "alpha00000000000"]);
  expect(visited.totalCount).toBe(2);
});

test("browsing and search each take one D1 round trip", async () => {
  loneQueries = 0;
  await caller().getAllPaginated({ filter: "has-items" });
  expect(batches).toEqual([2]); // the page (with items) and the count
  expect(loneQueries).toBe(0);
  batches.length = 0;
  const love = await caller().getAllPaginated({ query: "love" });
  expect(batches).toEqual([]);
  expect(loneQueries).toBe(1);
  expect(love.listings[0].items.map(({ value }) => value)).toEqual([
    "love song",
    "d2",
  ]);
});

test("search counts the unscanned tail and preserves totals beyond the last page", async () => {
  addList(9, "other00000000000", "Other", ["love", "love"], 1);
  addList(17, "newer00000000000", "Love", [], 1);
  const all = (await caller().getAllPaginated({})).listings;
  for (const [filter, ids] of [
    [undefined, [17, 9, 4, 3]],
    ["visited", [17, 9, 3]],
    ["has-items", [9, 4, 3]],
    ["empty", [17]],
  ] as const) {
    const expected = all.filter((row) => ids.some((id) => row.id === id));
    for (const offset of [0, 1, 2, 3, 4, 1_000_000]) {
      expect(
        await caller().getAllPaginated({
          query: "LOVE",
          limit: 2,
          offset,
          filter,
        })
      ).toEqual({
        listings: expected.slice(offset, offset + 2),
        totalCount: expected.length,
      });
    }
  }
  expect(await caller().getAllPaginated({ query: "absent" })).toEqual({
    listings: [],
    totalCount: 0,
  });
});

test("search matches labels, titles and item values, newest first", async () => {
  const love = await caller().getAllPaginated({ query: "love" });
  expect(labels(love)).toEqual(["delta00000000000", "charlie000000000"]);
  expect(love.totalCount).toBe(2);

  const byLabel = await caller().getAllPaginated({ query: "ALPH" });
  expect(labels(byLabel)).toEqual(["alpha00000000000"]);
});

test("featured lists come as previews in insertion order, most visited first", async () => {
  const featured = await caller().getFeatured();
  const alpha = featured.find(({ label }) => label === "alpha00000000000");
  expect(alpha).toEqual({
    label: "alpha00000000000",
    title: "Oldest",
    itemCount: 3,
    preview: ["a1", "a2", "a3"],
  });
  expect(featured[0].label).toBe("alpha00000000000"); // most visited first
});

test("refreshing featured re-ranks now, stamps the pool and logs it", async () => {
  const result = await caller().refreshFeatured();
  await Promise.all(background);

  expect(result).toMatchObject({ poolSize: 4, top: "Oldest" });
  expect(setCalls).toHaveLength(1);
  const [write] = setCalls;
  expect(write.key).toBe(FEATURED_CANDIDATES_KEY);
  expect(write.metadata).toEqual({
    refreshedAt: result.refreshedAt,
    source: "admin",
  });
  const pool = write.value as { label: string }[];
  // Visited lists lead in visit order; the filler follows.
  expect(pool.slice(0, 2).map(({ label }) => label)).toEqual([
    "alpha00000000000",
    "charlie000000000",
  ]);
  expect(new Set(pool.map(({ label }) => label)).size).toBe(4);
  expect(
    sqlite.query("SELECT action, targetCount FROM ActivityLog").all()
  ).toEqual([{ action: "featured_refresh", targetCount: 4 }]);
});

test("refreshing featured and reading its status require an admin session", async () => {
  const anonymous = caller("https://misorter.com/admin/trpc");
  await expect(anonymous.refreshFeatured()).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  await expect(anonymous.featuredStatus()).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  expect(setCalls).toEqual([]);
});

test("featured status reports no pool until one is cached", async () => {
  expect(await caller().featuredStatus()).toEqual({ cached: false });
});

test("featured status reports a manual refresh", async () => {
  const { refreshedAt } = await caller().refreshFeatured();
  expect(await caller().featuredStatus()).toEqual({
    cached: true,
    refreshedAt,
    source: "admin",
    poolSize: 4,
    top: "Oldest",
  });
});

test("a pool rebuilt by a request miss is stamped as such", async () => {
  const before = Date.now();
  await caller().getFeatured();
  await Promise.all(background);
  const status = await caller().featuredStatus();
  expect(status).toMatchObject({ cached: true, source: "request" });
  expect(status.cached && status.refreshedAt).toBeGreaterThanOrEqual(before);
});

test("an unstamped pool reads as an unknown refresh time", async () => {
  stored.set(FEATURED_CANDIDATES_KEY, {
    value: [{ label: "x", title: "X", itemCount: 0, preview: [] }],
    metadata: null,
  });
  expect(await caller().featuredStatus()).toEqual({
    cached: true,
    refreshedAt: null,
    source: null,
    poolSize: 1,
    top: "X",
  });
});

const childCounts = () =>
  sqlite
    .query(
      `SELECT
        (SELECT count(*) FROM Item WHERE listingLabel = ?1) AS items,
        (SELECT count(*) FROM Visit WHERE listingLabel = ?1) AS visits`
    )
    .all("alpha00000000000")[0];

test("deleting a list deletes its items and visits in the same batch", async () => {
  expect(childCounts()).toEqual({ items: 3, visits: 2 });
  await expect(
    caller().delete({ label: "alpha00000000000" })
  ).resolves.toMatchObject({
    success: true,
  });
  expect(batches).toEqual([3]); // items, visits and the list together
  expect(childCounts()).toEqual({ items: 0, visits: 0 });
  // Other lists keep theirs.
  const charlie = await caller().getAllPaginated({ query: "charlie000000000" });
  expect(charlie.listings[0].items).toEqual([
    expect.objectContaining({ value: "c1" }),
  ]);
});

test("bulk deletes remove children of every deleted list and clear orphans", async () => {
  // Rows orphaned by a delete that predates the cascade.
  sqlite
    .query(
      "INSERT INTO Item (value, listingLabel) VALUES ('x', 'gone000000000000')"
    )
    .run();
  const result = await caller().deleteMany({
    labels: ["alpha00000000000", "charlie000000000", "gone000000000000"],
  });
  expect(result).toEqual({ success: true, deletedCount: 2, notFoundCount: 1 });
  const left = sqlite
    .query(
      "SELECT listingLabel, count(*) AS n FROM Item GROUP BY listingLabel UNION ALL SELECT 'visits:' || listingLabel, count(*) FROM Visit GROUP BY listingLabel"
    )
    .all();
  expect(left).toEqual([{ listingLabel: "delta00000000000", n: 2 }]);
});

test("a visit is recorded only while its list exists", async () => {
  const visitRows = () =>
    sqlite.query("SELECT listingLabel, source FROM Visit WHERE id > 3").all();
  const visitHeaders = {
    "CF-Connecting-IP": "203.0.113.1",
    "X-Forwarded-For": "198.51.100.1",
  };
  await caller("http://localhost/trpc", visitHeaders).createVisit({
    label: "delta00000000000",
    source: "URL",
  });
  await caller("http://localhost/trpc", visitHeaders).createVisit({
    label: "missing000000000",
    source: "FEATURED",
  });
  await Promise.all(background);
  expect(limitVisit.mock.calls.map(([{ key }]) => key)).toEqual([
    "203.0.113.1",
    "203.0.113.1",
  ]);
  expect(batches).toEqual([2, 2]);
  expect(visitRows()).toEqual([
    { listingLabel: "delta00000000000", source: "URL" },
  ]);
  const counts = sqlite
    .query(
      "SELECT label, visitCount FROM Listing WHERE label = 'delta00000000000'"
    )
    .all();
  expect(counts).toEqual([{ label: "delta00000000000", visitCount: 1 }]);
});

test("a denied visit silently succeeds without opening D1", async () => {
  limitVisit.mockResolvedValueOnce({ success: false });
  const visitor = caller("http://localhost/trpc", {
    "X-Forwarded-For": "198.51.100.1",
    "X-Real-IP": "192.0.2.1",
  });
  await expect(
    visitor.createVisit({ label: "delta00000000000", source: "URL" })
  ).resolves.toEqual({ success: true });
  await Promise.all(background);
  expect(limitVisit.mock.calls.map(([{ key }]) => key)).toEqual(["unknown"]);
  expect(getDb).not.toHaveBeenCalled();
});

test("a visit limiter outage drops analytics without failing the call", async () => {
  limitVisit.mockRejectedValueOnce(new Error("Limiter unavailable"));
  const log = console.error;
  console.error = () => {};
  try {
    await expect(
      caller().createVisit({ label: "delta00000000000" })
    ).resolves.toEqual({ success: true });
    await Promise.all(background);
    expect(getDb).not.toHaveBeenCalled();
  } finally {
    console.error = log;
  }
});

test("deletes drop both list key formats and the featured pool, found or not", async () => {
  const alpha = "alpha00000000000";
  const gone = "gone000000000000";
  await caller().delete({ label: alpha });
  await Promise.all(background.splice(0));
  await expect(caller().delete({ label: gone })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await Promise.all(background.splice(0));
  await expect(caller().deleteMany({ labels: [gone] })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await Promise.all(background.splice(0));
  const expected = (label: string) => [
    listCacheKey(label),
    label, // the pre-namespace key, which older Worker versions read
    FEATURED_CANDIDATES_KEY,
    "featured:candidates", // the v1 pool, which older Worker versions read
  ];
  // Each delete drops them twice: again after REPLICA_LAG_GRACE_MS.
  expect(deletedKeys).toEqual([
    expected(alpha),
    expected(alpha),
    expected(gone),
    expected(gone),
    expected(gone),
    expected(gone),
  ]);
});

test("admin deletes reject strings that are not list labels", async () => {
  for (const label of ["featured:candidates", "notice:schedule", "short"]) {
    await expect(caller().delete({ label })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      caller().deleteMany({ labels: ["alpha00000000000", label] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }
  expect(deletedKeys).toEqual([]);
  expect(childCounts()).toEqual({ items: 3, visits: 2 });
});

test("search matches text literally, ASCII case-insensitively, like LIKE did", async () => {
  const values = [
    "100% pure",
    "1000 pure",
    "snake_case",
    "snakeXcase",
    "back\\slash",
    "Ärger",
    "MiXeD CaSe",
    "x".repeat(80) + " tail",
  ];
  values.forEach((value, i) =>
    addList(10 + i, `search${i}`.padEnd(16, "0"), `Title ${i}`, [value])
  );
  const escape = (term: string) =>
    term.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
  // The previous LIKE search, run directly (SQLite's own limit is 50,000
  // bytes; D1's 50-byte cap is what broke it in production).
  const likeMatches = (term: string) =>
    values.filter(
      (value) =>
        (
          sqlite
            .query("SELECT ? LIKE ? ESCAPE '\\' AS hit")
            .get(value, `%${escape(term)}%`) as { hit: number }
        ).hit === 1
    );
  for (const term of [
    "%",
    "0% p",
    "_",
    "e_c",
    "\\",
    "k\\s",
    "mixed case",
    "ärger",
    "ÄRGER",
    "x".repeat(60),
  ]) {
    const found = await caller().getAllPaginated({ query: term, limit: 100 });
    const matched = found.listings
      .flatMap(({ items }) => items.map(({ value }) => value))
      .filter((value) => values.includes(value))
      .sort();
    expect([term, matched]).toEqual([term, likeMatches(term).sort()]);
  }
  // Non-ASCII letters are not case-folded, as before.
  expect(likeMatches("ärger")).toEqual([]);
  expect(likeMatches("x".repeat(60))).toEqual(["x".repeat(80) + " tail"]);
});

test("paging accepts only bounded whole numbers", async () => {
  for (const page of [
    { limit: 1.5 },
    { limit: 0 },
    { limit: 101 },
    { offset: -1 },
    { offset: 2.5 },
    { offset: Number.MAX_SAFE_INTEGER },
  ])
    await expect(caller().getAllPaginated(page)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  expect(batches).toEqual([]);
});
