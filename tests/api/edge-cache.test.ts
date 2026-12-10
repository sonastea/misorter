import { beforeEach, expect, mock, spyOn, test } from "bun:test";

// Mock external storage only: the real notice router and refresh logic run.
type Row = {
  id: number;
  message: string;
  type: "info" | "warning" | "error" | "success";
  isActive: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
let scheduleRows: Row[] = [];
let candidateRows: unknown[] = [];
const background: Promise<unknown>[] = [];

// Drizzle query builders are thenables; resolve to the canned rows.
const builder = (rows: () => unknown[]) => {
  const chain: Record<string, unknown> = {};
  for (const method of [
    "from",
    "where",
    "orderBy",
    "limit",
    "leftJoin",
    "groupBy",
  ])
    chain[method] = () => chain;
  chain.as = () => ({ visitCount: 0, listingLabel: "" });
  chain.then = (
    resolve: (value: unknown[]) => unknown,
    reject: (e: unknown) => unknown
  ) => Promise.resolve(rows()).then(resolve, reject);
  return chain;
};
const select = mock(() => builder(() => scheduleRows));
// The ranking query is raw SQL through `db.all` (see featured-ranking.test.ts
// for its behavior against real SQLite).
const all = mock(async () => candidateRows);
const getDb = mock(() => ({ select, all }));

const store = new Map<
  string,
  { value: unknown; metadata: { refreshedAt: number; source?: string } | null }
>();
const cacheSet = mock(
  async (
    key: string,
    value: unknown,
    _ttl: number,
    metadata?: { refreshedAt: number; source?: string }
  ) => {
    store.set(key, {
      value: JSON.parse(JSON.stringify(value)),
      metadata: metadata ?? null,
    });
  }
);
mock.module("../../src/db/client", () => ({ getDb, getReadDb: getDb }));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async (key: string) => store.get(key)?.value ?? null,
    getMany: async (keys: string[]) => keys.map(() => null),
    set: cacheSet,
    del: async () => {},
  }),
}));

const { noticeRouter, NOTICE_SCHEDULE_KEY } =
  await import("../../src/backend/router/notice");
const { refreshEdgeCaches } = await import("../../src/server/refresh");
const { FEATURED_CANDIDATES_KEY } =
  await import("../../src/backend/router/listing");
const caller = noticeRouter.createCaller({
  req: new Request("http://localhost/trpc"),
  resHeaders: new Headers(),
  waitUntil: (promise) => {
    background.push(promise);
  },
});

const at = (offsetMs: number) => new Date(Date.now() + offsetMs);
const notice = (id: number, fields: Partial<Row>): Row => ({
  id,
  message: `Notice ${id}`,
  type: "info",
  isActive: null,
  expiresAt: null,
  createdAt: at(-id * 1000),
  updatedAt: at(-id * 1000),
  ...fields,
});

beforeEach(() => {
  store.clear();
  select.mockClear();
  all.mockClear();
  getDb.mockClear();
  cacheSet.mockClear();
  background.length = 0;
  scheduleRows = [];
  candidateRows = [];
});

test("a notice cache miss reads D1 once and caches the schedule", async () => {
  scheduleRows = [notice(1, { message: "Live" })];
  await expect(caller.getActive()).resolves.toMatchObject({ message: "Live" });
  await Promise.all(background);
  expect(store.has(NOTICE_SCHEDULE_KEY)).toBe(true);

  getDb.mockClear();
  const second = await caller.getActive();
  expect(getDb).not.toHaveBeenCalled();
  expect(second).toMatchObject({ id: 1, message: "Live" });
  expect(second?.createdAt).toBeInstanceOf(Date);
});

test("cached notices still honor start and expiry times per request", async () => {
  store.set(NOTICE_SCHEDULE_KEY, {
    value: JSON.parse(
      JSON.stringify([
        notice(1, { message: "Scheduled", isActive: at(60_000) }),
        notice(2, { message: "Expired", expiresAt: at(-1) }),
        notice(3, { message: "Current", expiresAt: at(60_000) }),
        notice(4, { message: "Older" }),
      ])
    ),
    metadata: null,
  });
  await expect(caller.getActive()).resolves.toMatchObject({
    message: "Current",
  });
  expect(getDb).not.toHaveBeenCalled();

  store.set(NOTICE_SCHEDULE_KEY, { value: [], metadata: null });
  await expect(caller.getActive()).resolves.toBeNull();
  expect(getDb).not.toHaveBeenCalled();
});

test("the cron re-ranks featured lists into KV and leaves notices alone", async () => {
  const at = Date.UTC(2030, 0, 1, 6);
  candidateRows = [
    { label: "top", title: "Top", itemCount: 2, preview: '["A","B"]' },
  ];

  await refreshEdgeCaches(at);
  expect(all).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
  expect(cacheSet).toHaveBeenCalledTimes(1);
  expect(cacheSet).toHaveBeenCalledWith(
    FEATURED_CANDIDATES_KEY,
    [{ label: "top", title: "Top", itemCount: 2, preview: ["A", "B"] }],
    expect.any(Number),
    { refreshedAt: at, source: "scheduled" }
  );
  // The entry outlives the 6-hour schedule, so one missed run is harmless.
  expect(cacheSet.mock.calls[0][2]).toBeGreaterThan(6 * 60 * 60);
  expect(store.has(NOTICE_SCHEDULE_KEY)).toBe(false);
});

test("a failed re-rank is logged and leaves the cache untouched", async () => {
  all.mockImplementationOnce(async () => {
    throw new Error("D1 unavailable");
  });
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await refreshEdgeCaches(Date.now());
    expect(cacheSet).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      "Scheduled cache refresh failed:",
      expect.any(Error)
    );
  } finally {
    log.mockRestore();
  }
});
