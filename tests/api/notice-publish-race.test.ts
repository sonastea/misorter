import { Database } from "bun:sqlite";
import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as schema from "../../src/db/schema";

// Out-of-order publication of the notice schedule: a write that read
// schedule A lands after a later change published B. The real notice router
// runs against SQLite built from the D1 migrations; KV is an in-memory store
// whose next write can be held back, and waits are instant.
const migrationsDir = join(import.meta.dir, "../../migrations");
let sqlite: Database;
let db: ReturnType<typeof drizzle<typeof schema.relations>>;

const store = new Map<string, unknown>();
// The next KV write waits for this.
let holdNextWrite: Promise<void> | undefined;
const background: Promise<unknown>[] = [];

mock.module("../../src/db/client", () => ({
  getDb: () => db,
  getReadDb: () => db,
}));
mock.module("../../src/utils/delay", () => ({ delay: async () => {} }));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: unknown) => {
      const held = holdNextWrite;
      holdNextWrite = undefined;
      if (held) await held;
      store.set(key, JSON.parse(JSON.stringify(value)));
    },
    del: async (...keys: string[]) => {
      for (const key of keys) store.delete(key);
    },
  }),
}));
process.env.ACCESS_DEV_EMAIL = "admin@localhost";

const { noticeRouter, NOTICE_SCHEDULE_KEY } =
  await import("../../src/backend/router/notice");
const caller = (path: "/trpc" | "/admin/trpc") =>
  noticeRouter.createCaller({
    req: new Request(`http://localhost${path}`),
    resHeaders: new Headers(),
    waitUntil: (promise) => {
      background.push(promise);
    },
  });

/** Holds the next KV write until the returned function is called. */
const holdWrite = () => {
  let release!: () => void;
  holdNextWrite = new Promise((resolve) => {
    release = resolve;
  });
  return release;
};

const settle = async () => {
  while (background.length > 0) await background.shift();
};

const cachedMessages = () =>
  (store.get(NOTICE_SCHEDULE_KEY) as { message: string }[] | undefined)?.map(
    ({ message }) => message
  );

const input = {
  type: "info" as const,
  startsAt: null,
  expiresAt: null,
};

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
  db = drizzle({ client: sqlite, relations: schema.relations });
  Object.assign(db, {
    batch: async (queries: PromiseLike<unknown>[]) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    },
  });
  store.clear();
  holdNextWrite = undefined;
  background.length = 0;
});

test("a cold fill of schedule A that lands after B was published doesn't replace it", async () => {
  await caller("/admin/trpc").upsert({ ...input, message: "A" });
  await settle();
  store.clear(); // expired, say

  // A visitor's cold fill reads A; its put is held.
  const release = holdWrite();
  await expect(caller("/trpc").getActive()).resolves.toMatchObject({
    message: "A",
  });
  const fill = background.splice(0);

  // The admin saves B, which is published.
  await caller("/admin/trpc").upsert({ ...input, message: "B" });
  await settle();
  expect(cachedMessages()).toEqual(["B"]);

  // The fill's put of A lands last, and is dropped again.
  release();
  await Promise.all(fill);
  expect(cachedMessages()).toBeUndefined();
  await expect(caller("/trpc").getActive()).resolves.toMatchObject({
    message: "B",
  });
  await settle();
  expect(cachedMessages()).toEqual(["B"]);
});

test("an earlier save's publication that lands after a removal doesn't revive it", async () => {
  const release = holdWrite();
  await caller("/admin/trpc").upsert({ ...input, message: "A" });
  const save = background.splice(0);

  await caller("/admin/trpc").delete();
  await settle();
  expect(cachedMessages()).toEqual([]);

  release();
  await Promise.all(save);
  expect(cachedMessages()).toBeUndefined();
  await expect(caller("/trpc").getActive()).resolves.toBeNull();
});

test("an up-to-date publication is kept", async () => {
  await caller("/admin/trpc").upsert({ ...input, message: "A" });
  await settle();
  expect(cachedMessages()).toEqual(["A"]);
  store.clear();
  await caller("/trpc").getActive();
  await settle();
  expect(cachedMessages()).toEqual(["A"]);
});
