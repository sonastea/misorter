/* eslint @typescript-eslint/no-unused-vars: ["error", { "argsIgnorePattern": "^_" }] -- Mock signatures keep storage arguments for call assertions. */
import { beforeEach, expect, mock, test } from "bun:test";
import { activityLogs, notices } from "../../src/db/schema";

// Mock external storage and auth only: the real notice router runs.
type Row = {
  id: number;
  message: string;
  type: "info" | "warning" | "error" | "success";
  isActive: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
let rows: Row[] = [];
let user: { id: string } | null = { id: "admin" };
const calls: { op: string; table?: unknown; values?: unknown }[] = [];
const background: Promise<unknown>[] = [];

// A thenable stand-in for Drizzle's chainable query builders.
const chain = (resolve: () => unknown) => {
  const self: Record<string, unknown> = {};
  for (const method of ["from", "where", "orderBy", "limit", "returning"])
    self[method] = () => self;
  self.then = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
    Promise.resolve().then(resolve).then(ok, fail);
  return self;
};

const db = {
  select: () => chain(() => rows),
  update: (table: unknown) => ({
    set: (values: Partial<Row>) => {
      calls.push({ op: "update", table, values });
      return chain(() => [{ ...rows[0], ...values }]);
    },
  }),
  delete: (table: unknown) => {
    calls.push({ op: "delete", table });
    return chain(() => {
      const removed = rows.map(({ id }) => ({ id }));
      return removed;
    });
  },
  insert: (table: unknown) => ({
    values: (values: Partial<Row>) => {
      calls.push({ op: "insert", table, values });
      return chain(() => [{ id: 7, createdAt: new Date(), ...values } as Row]);
    },
  }),
  batch: (queries: unknown[]) => Promise.all(queries),
};
const getDb = mock(() => db);
const cacheSet = mock(
  async (_key: string, _value: unknown, _ttl: number, _metadata?: unknown) => {}
);

mock.module("../../src/db/client", () => ({ getDb, getReadDb: getDb }));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async () => null,
    getWithMetadata: async () => ({ value: null, metadata: null }),
    getMany: async (keys: string[]) => keys.map(() => null),
    set: cacheSet,
    del: async () => {},
  }),
}));
// Fake only Supabase's client, not our auth module: the real session check
// (getVerifiedUser) runs, and no module-wide fake can leak into other test
// files. readSupabaseConfig() needs these to be set.
process.env.VITE_SUPABASE_URL = "https://auth.example.test";
process.env.VITE_SUPABASE_KEY = "test-key";
mock.module("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: user }, error: null }),
    },
  }),
}));

const { noticeRouter, NOTICE_SCHEDULE_KEY } =
  await import("../../src/backend/router/notice");
// A fresh request per call, as in production: the session check is cached
// per request.
const caller = () =>
  noticeRouter.createCaller({
    req: new Request("http://localhost/trpc", {
      headers: { cookie: "session=admin" },
    }),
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

beforeEach(() => {
  rows = [];
  user = { id: "admin" };
  calls.length = 0;
  background.length = 0;
  getDb.mockClear();
  cacheSet.mockClear();
});

test("notice admin procedures require a signed-in user", async () => {
  user = null;
  for (const run of [
    () => caller().getCurrent(),
    () => caller().upsert(input),
    () => caller().delete(),
  ])
    await expect(run()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(getDb).not.toHaveBeenCalled();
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
  expect(calls).toEqual([]);
});

test("the first save creates the notice, refreshes KV and logs it", async () => {
  const saved = await caller().upsert(input);
  expect(saved).toMatchObject({
    id: 7,
    message: "Maintenance tonight",
    type: "warning",
    isActive: null,
  });
  expect(calls.filter(({ table }) => table === notices)).toEqual([
    expect.objectContaining({ op: "insert" }),
  ]);
  await Promise.all(background);
  expect(cacheSet).toHaveBeenCalledWith(
    NOTICE_SCHEDULE_KEY,
    expect.any(Array),
    expect.any(Number),
    expect.objectContaining({ refreshedAt: expect.any(Number) })
  );
  expect(calls).toContainEqual(
    expect.objectContaining({
      op: "insert",
      table: activityLogs,
      values: expect.objectContaining({ action: "notice_update" }),
    })
  );
});

test("saving over an existing notice edits it and removes any others", async () => {
  const old = new Date(0);
  rows = [
    {
      id: 3,
      message: "Old",
      type: "info",
      isActive: null,
      expiresAt: null,
      createdAt: old,
      updatedAt: old,
    },
  ];
  const saved = await caller().upsert({ ...input, startsAt: at(hour / 2) });
  expect(saved.id).toBe(3);
  expect(saved.message).toBe("Maintenance tonight");
  const noticeCalls = calls.filter(({ table }) => table === notices);
  expect(noticeCalls.map(({ op }) => op)).toEqual(["update", "delete"]);
  expect(noticeCalls[0].values).toMatchObject({
    isActive: expect.any(Date),
    expiresAt: input.expiresAt,
  });
});

test("removing refreshes KV even when there was nothing to remove", async () => {
  await expect(caller().delete()).rejects.toMatchObject({ code: "NOT_FOUND" });
  await Promise.all(background);
  expect(cacheSet).toHaveBeenCalledWith(
    NOTICE_SCHEDULE_KEY,
    expect.any(Array),
    expect.any(Number),
    expect.anything()
  );

  rows = [
    {
      id: 1,
      message: "Bye",
      type: "info",
      isActive: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];
  await expect(caller().delete()).resolves.toEqual({ success: true });
});
