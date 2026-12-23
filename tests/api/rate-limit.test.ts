import { Database } from "bun:sqlite";
import {
  afterEach,
  beforeEach,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as schema from "../../src/db/schema";

// The real limiter and support router against SQLite built from the D1
// migrations. Only the Resend request is a stand-in.
const migrationsDir = join(import.meta.dir, "../../migrations");
let sqlite: Database;
let db: ReturnType<typeof drizzle<typeof schema.relations>>;
let d1Calls = 0;
const background: Promise<unknown>[] = [];

mock.module("../../src/db/client", () => ({
  getDb: () => db,
  getReadDb: () => db,
}));

const { createRateLimit, pruneRateLimits } =
  await import("../../src/utils/rate-limit");
const { supportRouter } = await import("../../src/backend/router/support");

const realFetch = globalThis.fetch;
const env = { ...process.env };
let emails: unknown[] = [];

const WINDOW = 60_000;
const T0 = Date.UTC(2030, 0, 1);

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(migrationsDir).sort())
    if (file.endsWith(".sql"))
      sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
  // A D1 call is one lone statement or one batch: the logger sees every
  // statement, and statements inside a batch count once, with their batch.
  let inBatch = false;
  db = drizzle({
    client: sqlite,
    relations: schema.relations,
    logger: {
      logQuery: () => {
        if (!inBatch) d1Calls++;
      },
    },
  });
  d1Calls = 0;
  Object.assign(db, {
    batch: async (queries: PromiseLike<unknown>[]) => {
      d1Calls++;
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
  background.length = 0;
  emails = [];
  process.env.RESEND_API_KEY = "re_test";
  process.env.SUPPORT_FROM_EMAIL = "from@example.com";
  process.env.SUPPORT_TO_EMAIL = "to@example.com";
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    emails.push(JSON.parse(String(init.body)));
    return Response.json({ id: "email_1" });
  }) as typeof fetch;
  setSystemTime(new Date(T0));
});

afterEach(() => {
  setSystemTime();
  globalThis.fetch = realFetch;
  process.env = { ...env };
});

const row = (key: string) =>
  sqlite
    .query("SELECT windowStart, count FROM RateLimit WHERE key = ?")
    .get(key);
const totalChanges = () =>
  (sqlite.query("SELECT total_changes() AS n").get() as { n: number }).n;

test("cron prunes only counters older than one day", async () => {
  const limiter = createRateLimit({ limit: 1, windowSeconds: 60, prefix: "t" });
  setSystemTime(new Date(T0 - 86_400_000 - WINDOW));
  await limiter.limit("expired");
  setSystemTime(new Date(T0));
  await limiter.limit("active");
  await pruneRateLimits(T0);
  expect(row(limiter.key("expired"))).toBeNull();
  expect(row(limiter.key("active"))).toMatchObject({ count: 1 });
});

test("cron prune retries D1 failures, logs their cause, then gives up", async () => {
  const limiter = createRateLimit({ limit: 1, windowSeconds: 60, prefix: "t" });
  setSystemTime(new Date(T0 - 86_400_000 - WINDOW));
  await limiter.limit("expired");

  const failure = new Error("Failed query: delete", {
    cause: new Error("D1_ERROR: Network connection lost."),
  });
  const realDelete = db.delete.bind(db);
  let calls = 0;
  let failures = 2;
  Object.assign(db, {
    delete: (table: typeof schema.rateLimits) => {
      calls++;
      if (failures-- > 0) throw failure;
      return realDelete(table);
    },
  });
  const realWarn = console.warn;
  const warn = mock<typeof console.warn>(() => {});
  console.warn = warn;
  try {
    await pruneRateLimits(T0, 0);
    expect(calls).toBe(3);
    expect(row(limiter.key("expired"))).toBeNull();
    expect(warn.mock.calls[0]?.[1]).toEqual({
      attempt: 1,
      reason: "Error: D1_ERROR: Network connection lost.",
    });

    calls = 0;
    failures = Infinity;
    await expect(pruneRateLimits(T0, 0)).rejects.toBe(failure);
    expect(calls).toBe(3);
  } finally {
    console.warn = realWarn;
  }
});

test("a full window denies without writing, and the next window starts over", async () => {
  const limiter = createRateLimit({ limit: 2, windowSeconds: 60, prefix: "t" });
  const results = [];
  for (let i = 0; i < 2; i++) results.push((await limiter.limit("ip")).success);
  const before = totalChanges();
  for (let i = 0; i < 3; i++) results.push((await limiter.limit("ip")).success);
  expect(results).toEqual([true, true, false, false, false]);
  expect(totalChanges()).toBe(before); // denials wrote nothing
  expect(row("t:ip")).toEqual({ windowStart: T0, count: 2 });

  setSystemTime(new Date(T0 + WINDOW));
  expect((await limiter.limit("ip")).success).toBe(true);
  expect(row("t:ip")).toEqual({ windowStart: T0 + WINDOW, count: 1 });
  // Other identifiers and prefixes count separately.
  expect(
    (
      await createRateLimit({ limit: 1, windowSeconds: 60, prefix: "u" }).limit(
        "ip"
      )
    ).success
  ).toBe(true);
});

test("a request stamped with an older window counts toward the current one", async () => {
  const limiter = createRateLimit({ limit: 2, windowSeconds: 60, prefix: "t" });
  setSystemTime(new Date(T0 + WINDOW));
  expect((await limiter.limit("ip")).success).toBe(true);
  // An isolate whose clock is a window behind.
  setSystemTime(new Date(T0 + WINDOW - 1));
  expect((await limiter.limit("ip")).success).toBe(true);
  expect(row("t:ip")).toEqual({ windowStart: T0 + WINDOW, count: 2 });
  // It can't reset the full window either.
  expect((await limiter.limit("ip")).success).toBe(false);
  expect(row("t:ip")).toEqual({ windowStart: T0 + WINDOW, count: 2 });
});

const submit = (ip = "1.1.1.1") =>
  supportRouter
    .createCaller({
      req: new Request("http://localhost/trpc", {
        headers: { "cf-connecting-ip": ip },
      }),
      resHeaders: new Headers(),
      waitUntil: (promise) => {
        background.push(promise);
      },
    })
    .submit({ type: "help", topic: "Bug", message: "It broke", email: null });

const submissions = () =>
  sqlite
    .query("SELECT type, topic, message, email FROM SupportSubmission")
    .all();

test("an admitted support submission is saved in one D1 call and emailed after", async () => {
  const result = await submit();
  expect(result).toEqual({
    success: true,
    id: 1,
    receivedAt: expect.any(Date),
  });
  expect(d1Calls).toBe(1);
  expect(submissions()).toEqual([
    { type: "help", topic: "Bug", message: "It broke", email: null },
  ]);
  await Promise.all(background);
  expect(emails).toEqual([
    expect.objectContaining({ subject: "[misorter] HELP - Bug" }),
  ]);
});

test("support delivery failure exports no message and survives collector failure", async () => {
  process.env.SIGNOZ_LOGS_ENDPOINT = JSON.stringify({
    url: "https://collector.test/v1/logs",
    token: "collector-secret",
  });
  const logs: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (url === "https://collector.test/v1/logs") logs.push(String(init.body));
    return Response.json(
      { message: "private provider message" },
      { status: 503 }
    );
  }) as typeof fetch;
  expect((await submit()).success).toBe(true);
  await Promise.all(background);
  expect(logs).toHaveLength(1);
  expect(logs[0]).toContain("support.email_failed");
  expect(logs[0]).not.toMatch(/It broke|private|Bug|collector-secret/);
});

test("a rate-limited support submission writes and sends nothing", async () => {
  for (let i = 0; i < 5; i++) await submit();
  const before = totalChanges();
  await Promise.all(background);
  emails = [];
  await expect(submit()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  expect(totalChanges()).toBe(before);
  expect(submissions()).toHaveLength(5);
  await Promise.all(background);
  expect(emails).toEqual([]);
  // Another address is still admitted.
  await expect(submit("2.2.2.2")).resolves.toMatchObject({ success: true });
});
