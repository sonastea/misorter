/* eslint @typescript-eslint/no-unused-vars: ["error", { "argsIgnorePattern": "^_" }] -- Mock signatures keep storage arguments for call assertions. */
import { Database } from "bun:sqlite";
import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as schema from "../../src/db/schema";

// The real notice router against SQLite built from the D1 migrations. Only
// KV and the Access sign-in are stand-ins.
const migrationsDir = join(import.meta.dir, "../../migrations");
let sqlite: Database;
let db: ReturnType<typeof drizzle<typeof schema.relations>>;
let dbCalls = 0;
// Runs inside the next batch, before its statements: another admin's request
// that lands just before this one's D1 call.
let beforeNextBatch: (() => void) | undefined;
const background: Promise<unknown>[] = [];

mock.module("../../src/db/client", () => ({
  getDb: () => {
    dbCalls++;
    return db;
  },
  getReadDb: () => db,
}));
const cacheSet = mock(
  async (_key: string, _value: unknown, _ttl: number, _metadata?: unknown) => {}
);
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async () => null,
    set: cacheSet,
    del: async () => {},
  }),
}));
// Signed in through the localhost dev sign-in (see src/backend/auth.ts), so
// the real session check runs without mocking any module.
process.env.ACCESS_DEV_EMAIL = "admin@localhost";

const { noticeRouter, NOTICE_SCHEDULE_KEY } =
  await import("../../src/backend/router/notice");
// A fresh request per call, as in production: the session check is cached
// per request.
const caller = () =>
  noticeRouter.createCaller({
    req: new Request("http://localhost/admin/trpc"),
    resHeaders: new Headers(),
    waitUntil: (promise) => {
      background.push(promise);
    },
  });

const hour = 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(Date.now() + offsetMs);
const input = {
  message: "  Maintenance tonight  ",
  type: "warning" as const,
  startsAt: null,
  expiresAt: at(hour),
};

const stored = () =>
  sqlite.query("SELECT id, message, type FROM Notice ORDER BY id").all();
const logged = () =>
  sqlite.query("SELECT action, details FROM ActivityLog ORDER BY id").all();
const addNotice = (id: number, message: string, createdAt: number) =>
  sqlite
    .query(
      "INSERT INTO Notice (id, message, type, createdAt, updatedAt) VALUES (?, ?, 'info', ?, ?)"
    )
    .run(id, message, createdAt, createdAt);

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
  db = drizzle({ client: sqlite, relations: schema.relations });
  // Drizzle's Bun SQLite driver has no batch(). D1 runs a batch's statements
  // in order, one batch at a time on the primary; this queue mirrors that
  // (minus the rollback on failure).
  let queue: Promise<unknown> = Promise.resolve();
  Object.assign(db, {
    batch: (queries: PromiseLike<unknown>[]) => {
      const run = queue.then(async () => {
        const hook = beforeNextBatch;
        beforeNextBatch = undefined;
        hook?.();
        const results: unknown[] = [];
        for (const query of queries) results.push(await query);
        return results;
      });
      queue = run.catch(() => {});
      return run;
    },
  });
  process.env.ACCESS_DEV_EMAIL = "admin@localhost";
  dbCalls = 0;
  beforeNextBatch = undefined;
  background.length = 0;
  cacheSet.mockClear();
});

test("notice admin procedures require a signed-in user", async () => {
  delete process.env.ACCESS_DEV_EMAIL; // signed out
  for (const run of [
    () => caller().getCurrent(),
    () => caller().upsert(input),
    () => caller().delete(),
  ])
    await expect(run()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(dbCalls).toBe(0);
});

test("invalid schedules are rejected before touching D1", async () => {
  for (const bad of [
    { ...input, message: "   " },
    { ...input, startsAt: at(2 * hour), expiresAt: at(hour) },
    { ...input, expiresAt: at(-hour) },
  ])
    await expect(caller().upsert(bad)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  expect(dbCalls).toBe(0);
});

test("the first save creates the notice, refreshes KV and logs it", async () => {
  const saved = await caller().upsert(input);
  expect(saved).toMatchObject({
    message: "Maintenance tonight",
    type: "warning",
    isActive: null,
    expiresAt: input.expiresAt,
  });
  expect(stored()).toEqual([
    { id: saved.id, message: "Maintenance tonight", type: "warning" },
  ]);
  await Promise.all(background);
  expect(cacheSet).toHaveBeenCalledWith(
    NOTICE_SCHEDULE_KEY,
    [expect.objectContaining({ id: saved.id })],
    expect.any(Number),
    expect.objectContaining({ refreshedAt: expect.any(Number) })
  );
  expect(logged()).toEqual([
    { action: "notice_update", details: "Created warning notice" },
  ]);
});

test("saving over existing notices edits the newest and removes the others", async () => {
  addNotice(3, "Old", 1000);
  addNotice(2, "Newest", 2000);
  addNotice(4, "Older", 500);
  const saved = await caller().upsert({ ...input, startsAt: at(hour / 2) });
  expect(saved).toMatchObject({
    id: 2,
    message: "Maintenance tonight",
    isActive: expect.any(Date),
    createdAt: new Date(2000),
  });
  expect(stored()).toEqual([
    { id: 2, message: "Maintenance tonight", type: "warning" },
  ]);
  await Promise.all(background);
  expect(logged()).toEqual([
    { action: "notice_update", details: "Updated warning notice" },
  ]);
});

test("concurrent first saves leave a single notice", async () => {
  const [first, second] = await Promise.all([
    caller().upsert({ ...input, message: "First" }),
    caller().upsert({ ...input, message: "Second" }),
  ]);
  expect(second.id).toBe(first.id);
  expect(stored()).toEqual([
    { id: first.id, message: "Second", type: "warning" },
  ]);
});

test("each committed notice change reports the actual previous text and escapes Telegram markup", async () => {
  const env = { ...process.env };
  const originalFetch = globalThis.fetch;
  const messages: string[] = [];
  const records: string[] = [];
  process.env.ADMIN_TELEGRAM = JSON.stringify({
    botToken: "123:test",
    chatId: 42,
  });
  process.env.SIGNOZ_LOGS_ENDPOINT = JSON.stringify({
    url: "https://collector.example.org/v1/logs",
    token: "test",
  });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (url.startsWith("https://api.telegram.org/")) {
      messages.push(JSON.parse(String(init.body)).text);
      return Response.json({ ok: true });
    }
    records.push(String(init.body));
    return Response.json({});
  }) as typeof fetch;
  try {
    await caller().upsert({ ...input, message: "First" });
    beforeNextBatch = () => {
      sqlite.query("UPDATE Notice SET message = 'Intervening edit'").run();
    };
    await Promise.all([
      caller().upsert({ ...input, message: "<b>Second</b> & more" }),
      caller().upsert({ ...input, message: "Third" }),
    ]);
    await caller().delete();
    await Promise.all(background);
    expect(messages).toHaveLength(4);
    expect(messages[0]).toContain("Notice created");
    expect(messages[1]).toContain("Previous:<pre>Intervening edit</pre>");
    expect(messages[1]).toContain(
      "New:<pre>&lt;b&gt;Second&lt;/b&gt; &amp; more</pre>"
    );
    expect(messages[2]).toContain(
      "Previous:<pre>&lt;b&gt;Second&lt;/b&gt; &amp; more</pre>"
    );
    expect(messages[3]).toContain("Notice deleted");
    expect(messages[3]).toContain("Previous:<pre>Third</pre>");
    expect(records).toHaveLength(4);
    expect(records[1]).toContain("Intervening edit");
    expect(records[1]).toContain("<b>Second</b> & more");
    expect(records[2]).not.toContain("Intervening edit");
    expect(records[3]).toContain("Third");
    expect(records[3]).not.toContain("notice.new");
  } finally {
    globalThis.fetch = originalFetch;
    process.env = env;
  }
});

test("a save edits the notice that is current when it runs", async () => {
  addNotice(1, "Loaded by this admin", 1000);
  // Another admin removes it and saves a new notice in between.
  beforeNextBatch = () => {
    sqlite.query("DELETE FROM Notice").run();
    addNotice(5, "Saved in between", 2000);
  };
  const saved = await caller().upsert(input);
  expect(saved.id).toBe(5);
  expect(stored()).toEqual([
    { id: 5, message: "Maintenance tonight", type: "warning" },
  ]);
});

test("removing refreshes KV even when there was nothing to remove, logging only a removal", async () => {
  await expect(caller().delete()).rejects.toMatchObject({ code: "NOT_FOUND" });
  await Promise.all(background);
  expect(cacheSet).toHaveBeenCalledWith(
    NOTICE_SCHEDULE_KEY,
    [],
    expect.any(Number),
    expect.anything()
  );
  expect(logged()).toEqual([]);

  addNotice(1, "Bye", 1000);
  await expect(caller().delete()).resolves.toEqual({ success: true });
  await Promise.all(background);
  expect(stored()).toEqual([]);
  expect(logged()).toEqual([
    { action: "notice_delete", details: "Removed site notice" },
  ]);
});
