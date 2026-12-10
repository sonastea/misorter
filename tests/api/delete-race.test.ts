import { Database } from "bun:sqlite";
import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { SQL } from "drizzle-orm";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as schema from "../../src/db/schema";

// A cache fill that read a list on the primary just before an admin deleted
// it, and whose KV write lands after both invalidation passes. The real
// listing router runs against SQLite built from the D1 migrations; KV is an
// in-memory store whose writes can be held back, and waits are instant.
const migrationsDir = join(import.meta.dir, "../../migrations");
const LABEL = "doomed0000000000";
let sqlite: Database;
let db: ReturnType<typeof drizzle<typeof schema.relations>>;

const store = new Map<string, unknown>();
// While set, KV writes wait for it: a fill whose put is still in flight.
let latch: Promise<void> | undefined;
const background: Promise<unknown>[] = [];
const delays: number[] = [];

mock.module("../../src/db/client", () => ({
  getDb: () => db,
  getReadDb: () => db,
}));
mock.module("../../src/utils/delay", () => ({
  delay: async (ms: number) => {
    delays.push(ms);
  },
}));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async (key: string) => store.get(key) ?? null,
    getWithMetadata: async (key: string) => ({
      value: store.get(key) ?? null,
      metadata: null,
    }),
    set: async (key: string, value: unknown) => {
      const held = latch;
      if (held) await held;
      store.set(key, JSON.parse(JSON.stringify(value)));
    },
    del: async (...keys: string[]) => {
      for (const key of keys) store.delete(key);
    },
  }),
}));
process.env.ACCESS_DEV_EMAIL = "admin@localhost";

const { listingRouter, listCacheKey, FEATURED_CANDIDATES_KEY } =
  await import("../../src/backend/router/listing");
const caller = (path: "/trpc" | "/admin/trpc") =>
  listingRouter.createCaller({
    req: new Request(`http://localhost${path}`),
    resHeaders: new Headers(),
    waitUntil: (promise) => {
      background.push(promise);
    },
  });

/** Settles background work, including work queued while settling. */
const settle = async () => {
  while (background.length > 0) await background.shift();
};

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
  db = drizzle({ client: sqlite, relations: schema.relations });
  Object.assign(db, {
    // D1's batch runs statements in order in one round trip.
    batch: async (queries: PromiseLike<unknown>[]) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    },
    // Single-list reads use D1's run(), which returns rows with metadata.
    run: async (query: SQL) => ({
      results: await db.all(query),
      meta: { served_by_primary: true },
    }),
  });
  store.clear();
  latch = undefined;
  background.length = 0;
  delays.length = 0;
  sqlite
    .query(
      "INSERT INTO Listing (label, title, itemCount, visitCount) VALUES (?, 'Doomed', 1, 1)"
    )
    .run(LABEL);
  sqlite
    .query("INSERT INTO Item (value, listingLabel) VALUES ('only', ?)")
    .run(LABEL);
  sqlite.query("INSERT INTO Visit (listingLabel) VALUES (?)").run(LABEL);
});

test("a fill that lands after a delete's invalidation doesn't bring the list or its preview back", async () => {
  let release!: () => void;
  latch = new Promise((resolve) => {
    release = resolve;
  });

  // Both fills read the live list from the primary; their puts are held.
  await expect(caller("/trpc").get({ label: LABEL })).resolves.toMatchObject({
    title: "Doomed",
  });
  const featured = await caller("/trpc").getFeatured();
  expect(featured.map(({ label }) => label)).toEqual([LABEL]);
  const fills = background.splice(0);

  // The delete commits and both invalidation passes run to completion.
  latch = undefined;
  await caller("/admin/trpc").delete({ label: LABEL });
  await settle();
  expect(store.size).toBe(0);

  // Only now do the stale puts land.
  release();
  await Promise.all(fills);
  await settle();

  expect(store.has(listCacheKey(LABEL))).toBe(false);
  expect(store.has(FEATURED_CANDIDATES_KEY)).toBe(false);
  await expect(caller("/trpc").get({ label: LABEL })).resolves.toBeNull();
  await expect(caller("/trpc").getFeatured()).resolves.toEqual([]);
  // The correcting deletes waited out KV's one-write-per-second limit.
  expect(delays.filter((ms) => ms >= 1000 && ms < 2000)).toHaveLength(2);
});

test("a fill that lands before the delete commits is dropped by the delete", async () => {
  await caller("/trpc").get({ label: LABEL });
  await caller("/trpc").getFeatured();
  await settle();
  expect(store.has(listCacheKey(LABEL))).toBe(true);
  expect(store.has(FEATURED_CANDIDATES_KEY)).toBe(true);
  // The fills found their list still there and kept their entries.
  expect(delays).toEqual([]);

  await caller("/admin/trpc").delete({ label: LABEL });
  await settle();
  expect(store.size).toBe(0);
});
