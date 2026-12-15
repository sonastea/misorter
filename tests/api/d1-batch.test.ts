import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { D1Database } from "@cloudflare/workers-types/index.ts";
import { drizzle } from "drizzle-orm/d1";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import * as schema from "../../src/db/schema";
import { setBindings, type Env } from "../../src/utils/bindings";

// The real listing router against real D1: Wrangler's local simulation
// (workerd's D1, in memory), which runs a batch as one transaction the way
// production does. The SQLite-backed tests elsewhere mirror batch() without
// rollback; this checks that a denied statement undoes the whole batch.
// Statements are denied by triggers, as a failing write would be.
const migrationsDir = join(import.meta.dir, "../../migrations");
let proxy: Awaited<ReturnType<typeof getPlatformProxy<Required<Env>>>>;
let client = 0;
let d1: D1Database;
const background: Promise<unknown>[] = [];

mock.module("../../src/db/client", () => ({
  getDb: () => drizzle(d1, { relations: schema.relations }),
  getReadDb: () => drizzle(d1, { relations: schema.relations }),
}));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async () => null,
    getWithMetadata: async () => ({ value: null, metadata: null }),
    set: async () => {},
    del: async () => {},
  }),
}));
mock.module("../../src/utils/delay", () => ({ delay: async () => {} }));
process.env.ACCESS_DEV_EMAIL = "admin@localhost";

const { listingRouter } = await import("../../src/backend/router/listing");
const caller = (path: "/trpc" | "/admin/trpc") =>
  listingRouter.createCaller({
    req: new Request(`http://localhost${path}`, {
      headers: { "CF-Connecting-IP": `192.0.2.${client}` },
    }),
    resHeaders: new Headers(),
    waitUntil: (promise) => {
      background.push(promise);
    },
  });

const count = async (table: string, where = "1") =>
  (await d1
    .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)
    .first<{ n: number }>())!.n;

/** Makes D1 reject a statement: a trigger that aborts it. */
const deny = (name: string, event: string, when = "1") =>
  d1
    .prepare(
      `CREATE TRIGGER ${name} BEFORE ${event} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'denied'); END`
    )
    .run();

beforeAll(async () => {
  proxy = await getPlatformProxy<Required<Env>>({
    configPath: join(import.meta.dir, "../../wrangler.jsonc"),
    persist: false,
  });
  d1 = proxy.env.DB;
  setBindings(proxy.env);
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      for (const statement of readFileSync(join(migrationsDir, file), "utf8")
        .split("--> statement-breakpoint")
        .map((part) => part.trim())
        .filter(Boolean))
        await d1.prepare(statement).run();
}, 30_000);

afterAll(async () => {
  await proxy?.dispose();
});

beforeEach(async () => {
  client++; // Give each test its own local rate-limit counters.
  background.length = 0;
  const { results } = await d1
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
    .all<{ name: string }>();
  await d1.batch([
    ...results.map(({ name }) => d1.prepare(`DROP TRIGGER ${name}`)),
    d1.prepare("DELETE FROM Item"),
    d1.prepare("DELETE FROM Visit"),
    d1.prepare("DELETE FROM Listing"),
  ]);
});

for (const size of [50, 51, 1_000]) {
  test(`creates ${size} items in input order and returns what D1 stored`, async () => {
    const draft = {
      title: "Many",
      items: Array.from({ length: size }, (_, i) => ({
        value: `${i}😀\n"\\${"x".repeat(990)}`,
      })),
    };
    const created = await caller("/trpc").create(draft);
    expect(created).toEqual({ label: created.label, ...draft });
    const { results } = await d1
      .prepare("SELECT value FROM Item WHERE listingLabel = ? ORDER BY id")
      .bind(created.label)
      .all();
    expect(results).toEqual(draft.items);
    expect(await count("Listing", `itemCount = ${size}`)).toBe(1);
  });
}

test("a denied item in a bulk insert rolls back the entire list", async () => {
  await deny("deny_item", "INSERT ON Item", "NEW.value = 'Item 119'");
  const draft = {
    title: "Many",
    items: Array.from({ length: 120 }, (_, i) => ({ value: `Item ${i}` })),
  };
  await expect(caller("/trpc").create(draft)).rejects.toMatchObject({
    code: "INTERNAL_SERVER_ERROR",
  });
  expect(await count("Listing")).toBe(0);
  expect(await count("Item")).toBe(0);
});

test("a denied list delete keeps the items and visits deleted before it", async () => {
  const { label } = await caller("/trpc").create({
    title: "Kept",
    items: [{ value: "A" }, { value: "B" }],
  });
  await caller("/trpc").createVisit({ label, source: "URL" });
  await Promise.all(background.splice(0));
  expect(await count("Visit")).toBe(1);

  await deny("deny_delete", "DELETE ON Listing");
  await expect(caller("/admin/trpc").delete({ label })).rejects.toThrow();
  expect(await count("Listing")).toBe(1);
  expect(await count("Item")).toBe(2);
  expect(await count("Visit")).toBe(1);
  // Nothing was deleted, so no invalidation was scheduled.
  expect(background).toEqual([]);
});

test("a denied visit row rolls back the visit counter bump", async () => {
  const { label } = await caller("/trpc").create({
    title: "Counted",
    items: [{ value: "A" }, { value: "B" }],
  });
  await deny("deny_visit", "INSERT ON Visit");
  const log = console.error;
  console.error = () => {};
  try {
    await caller("/trpc").createVisit({ label, source: "URL" });
    await Promise.all(background.splice(0));
  } finally {
    console.error = log;
  }
  expect(await count("Visit")).toBe(0);
  expect(await count("Listing", "visitCount = 0")).toBe(1);
});

test("D1 search returns typed rows and keeps the total on empty pages", async () => {
  const draft = {
    title: "Shared",
    items: [{ value: "rare_%" }, { value: "B" }],
  };
  await caller("/trpc").create(draft);
  const newest = await caller("/trpc").create(draft);
  const admin = caller("/admin/trpc");
  const search = { query: "RARE_%", limit: 1 };
  const first = await admin.getAllPaginated(search);
  expect(first.totalCount).toBe(2);
  expect(first.listings).toHaveLength(1);
  expect(first.listings[0].label).toBe(newest.label);
  expect(first.listings[0].createdAt).toBeInstanceOf(Date);
  expect(first.listings[0].items[0].value).toBe("rare_%");
  expect(await admin.getAllPaginated({ ...search, offset: 2 })).toEqual({
    listings: [],
    totalCount: 2,
  });
});
