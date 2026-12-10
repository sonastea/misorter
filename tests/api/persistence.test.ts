/* eslint @typescript-eslint/no-unused-vars: ["error", { "argsIgnorePattern": "^_" }] -- Mock signatures retain storage arguments for call assertions. */
import { beforeEach, expect, mock, spyOn, test } from "bun:test";
import { items, listings } from "../../src/db/schema";
import type { List } from "../../src/backend/router/listing";
import { serializeNativeJson } from "../../src/utils/list-transfer/serialize";

// Mock external storage only. The real tRPC validation and handlers run below.
// In particular, this batch stub makes no claim about D1 rollback.
let returnedItems: { id: number; value: string }[];
let insertFailure: Error | undefined;
let storedList: List | undefined;
let cacheWrite: Promise<void>;
const background: Promise<unknown>[] = [];
const insertListing = mock(
  (row: { label: string; title: string; itemCount: number }) => ({
    // Mirrors `.returning({ label, title })`.
    returning: async () => [{ label: row.label, title: row.title }],
  })
);
const insertItems = mock(
  (_rows: { listingLabel: string; value: string }[]) => ({
    returning: async () => {
      if (insertFailure) throw insertFailure;
      return returnedItems;
    },
  })
);
const findFirst = mock(async () => storedList);
const getDb = mock(() => ({
  // Statements are built eagerly by the mocks, so a batch just awaits them.
  batch: async (queries: Promise<unknown>[]) => Promise.all(queries),
  insert: (table: unknown) => {
    if (table === listings) return { values: insertListing };
    if (table === items) return { values: insertItems };
    throw new Error("Unexpected insertion table");
  },
  query: { listings: { findFirst } },
}));
const cacheGet = mock(async (_label: string): Promise<unknown> => null);
const cacheSet = mock(
  (_label: string, _value: unknown, _ttlSeconds: number) => cacheWrite
);
const cacheDelete = mock(async (..._labels: string[]) => {});
const cacheGetMany = mock(async (labels: string[]): Promise<unknown[]> =>
  labels.map(() => null)
);
// Replica reads share the primary mock, so "never touched D1" covers both.
mock.module("../../src/db/client", () => ({ getDb, getReadDb: getDb }));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: cacheGet,
    set: cacheSet,
    del: cacheDelete,
    getMany: cacheGetMany,
  }),
}));
const { listingRouter, listCacheKey } =
  await import("../../src/backend/router/listing");
const caller = listingRouter.createCaller({
  req: new Request("http://localhost/trpc"),
  resHeaders: new Headers(),
  waitUntil: (promise) => {
    background.push(promise);
  },
});

beforeEach(() => {
  for (const boundary of [
    insertListing,
    insertItems,
    findFirst,
    getDb,
    cacheGet,
    cacheSet,
    cacheDelete,
    cacheGetMany,
  ])
    boundary.mockClear();
  returnedItems = [
    { id: 30, value: "Zulu" },
    { id: 10, value: "Zulu" },
    { id: 20, value: " Alpha\n🎵 " },
  ];
  insertFailure = undefined;
  storedList = undefined;
  cacheWrite = Promise.resolve();
  background.length = 0;
});

test("direct creation enforces shared rules before persistence", async () => {
  for (const draft of [
    { title: "One", items: [{ value: "Only" }] },
    { title: "Blank", items: [{ value: "  " }, { value: "Valid" }] },
    {
      title: "Large",
      items: Array.from({ length: 1000 }, () => ({ value: "😀".repeat(1000) })),
    },
  ]) {
    await expect(caller.create(draft)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  }
  expect(getDb).not.toHaveBeenCalled();
});

test("creation preserves insertion values and orders returned rows under a fresh label", async () => {
  const draft = {
    title: "  Music 🎵  ",
    items: [{ value: "Zulu" }, { value: " Alpha\n🎵 " }, { value: "Zulu" }],
  };
  const first = await caller.create(draft);
  expect(first).toEqual({ label: expect.any(String), ...draft });
  expect(first.label).not.toBe("");
  expect(insertListing).toHaveBeenCalledWith({
    label: first.label,
    title: "  Music 🎵  ",
    itemCount: 3,
  });
  expect(insertItems).toHaveBeenCalledWith([
    { listingLabel: first.label, value: "Zulu" },
    { listingLabel: first.label, value: " Alpha\n🎵 " },
    { listingLabel: first.label, value: "Zulu" },
  ]);
  const second = await caller.create(draft);
  expect(second.label).not.toBe(first.label);
  expect(cacheSet).not.toHaveBeenCalled();
});

test("rejected or incomplete item insertion never reports successful creation", async () => {
  const draft = { title: "Failure", items: [{ value: "A" }, { value: "B" }] };
  insertFailure = new Error("Controlled storage failure");
  await expect(caller.create(draft)).rejects.toMatchObject({
    code: "INTERNAL_SERVER_ERROR",
    cause: insertFailure,
  });
  insertFailure = undefined;
  returnedItems = [{ id: 1, value: "A" }];
  await expect(caller.create(draft)).rejects.toMatchObject({
    code: "INTERNAL_SERVER_ERROR",
    message: "Failed to create listing items",
  });
  expect(cacheSet).not.toHaveBeenCalled();
});

test.each([
  ["parsed object (KV json default)", (list: List) => list],
  ["double-encoded JSON string", (list: List) => JSON.stringify(list)],
])("a cached list stored as a %s is served without D1", async (_, encode) => {
  const cached = {
    label: "warm000000000000",
    title: "Warm",
    items: [{ value: "A" }],
  };
  cacheGet.mockImplementationOnce(async () => encode(cached));
  await expect(caller.get({ label: "warm000000000000" })).resolves.toEqual(
    cached
  );
  expect(getDb).not.toHaveBeenCalled();
  expect(cacheDelete).not.toHaveBeenCalled();
});

test("a malformed cached list is overwritten from D1, never deleted", async () => {
  storedList = {
    label: "bad0000000000000",
    title: "Fresh",
    items: [{ value: "B" }],
  };
  cacheGet.mockImplementationOnce(async () => "{not json");
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(caller.get({ label: "bad0000000000000" })).resolves.toEqual(
      storedList
    );
    await Promise.all(background);
    // A delete could land after (and wipe) the replacement write.
    expect(cacheDelete).not.toHaveBeenCalled();
    expect(cacheSet).toHaveBeenCalledWith(
      listCacheKey("bad0000000000000"),
      storedList,
      expect.any(Number)
    );
    expect(findFirst).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
  }
});

test("a list missing on a lagging replica is confirmed on the primary", async () => {
  const fresh = {
    label: "new0000000000000",
    title: "Just created",
    items: [{ value: "A" }],
  };
  findFirst.mockImplementationOnce(async () => undefined);
  storedList = fresh;
  await expect(caller.get({ label: "new0000000000000" })).resolves.toEqual(
    fresh
  );
  expect(findFirst).toHaveBeenCalledTimes(2);
  await Promise.all(background);
  expect(cacheSet).toHaveBeenCalledWith(
    listCacheKey("new0000000000000"),
    fresh,
    expect.any(Number)
  );
});

test("warm featured caches answer without D1, keeping the top list first", async () => {
  const candidates = Array.from({ length: 8 }, (_, i) => ({
    id: i + 1,
    label: `list${i}`.padEnd(16, "0"),
    title: `Stale ${i}`,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  }));
  cacheGet.mockImplementationOnce(async () => candidates);
  cacheGetMany.mockImplementationOnce(async (keys: string[]) =>
    keys
      .map((key) => key.slice(listCacheKey("").length))
      .map((label) => ({
        label,
        title: `Fresh ${label}`,
        items: [{ value: label }],
      }))
  );
  const featured = await caller.getFeatured();
  expect(getDb).not.toHaveBeenCalled();
  expect(featured).toHaveLength(5);
  expect(featured[0].label).toBe("list000000000000");
  expect(new Set(featured.map(({ label }) => label)).size).toBe(5);
  for (const list of featured) {
    expect(list.title).toBe(`Fresh ${list.label}`);
    expect(list.items).toEqual([{ value: list.label }]);
    expect(list.createdAt).toBeInstanceOf(Date);
  }
});

test("legacy values remain readable and export identifies incompatibility without truncating", async () => {
  storedList = {
    label: "legacy0000000000",
    title: "Legacy",
    items: [{ value: "x".repeat(2001) }, { value: "Short" }],
  };
  const result = await caller.get({ label: "legacy0000000000" });
  expect(result).toEqual(storedList);
  const exported = serializeNativeJson({
    title: result?.title,
    items: result?.items,
  });
  expect(exported.success).toBe(false);
  if (exported.success) throw new Error("Legacy export unexpectedly accepted");
  expect(exported.issues).toContainEqual(
    expect.objectContaining({
      code: "item_length",
      path: ["items", 0, "value"],
    })
  );
  expect(result?.items).toEqual([
    { value: "x".repeat(2001) },
    { value: "Short" },
  ]);
  expect(insertListing).not.toHaveBeenCalled();
  await Promise.all(background);
});

test("a malformed cached list of a missing list is deleted once confirmed", async () => {
  cacheGet.mockImplementationOnce(async () => ({ label: 1 }));
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(caller.get({ label: "gone000000000000" })).resolves.toBe(null);
    await Promise.all(background);
    expect(cacheDelete).toHaveBeenCalledWith(listCacheKey("gone000000000000"));
    expect(cacheSet).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

test("labels that no list can have never reach KV or D1", async () => {
  for (const label of [
    "featured:candidates",
    "notice:schedule",
    "short",
    listCacheKey("aaaaaaaaaaaaaaaa"),
    "aaaaaaaaaaaaaaa_",
    "aaaaaaaaaaaaaaaaa",
    "",
  ]) {
    await expect(caller.get({ label })).resolves.toBeNull();
    await expect(caller.createVisit({ label })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  }
  expect(cacheGet).not.toHaveBeenCalled();
  expect(getDb).not.toHaveBeenCalled();
  expect(background).toEqual([]);
});
