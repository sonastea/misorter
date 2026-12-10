/* eslint @typescript-eslint/no-unused-vars: ["error", { "argsIgnorePattern": "^_" }] -- Mock signatures retain storage arguments for call assertions. */
import { beforeEach, expect, mock, spyOn, test } from "bun:test";
import { items, listings } from "../../src/db/schema";
import type { List } from "../../src/backend/router/listing";
import { serializeNativeJson } from "../../src/utils/list-transfer/serialize";

// Mock external storage only. The real tRPC validation and handlers run below.
// In particular, this batch stub makes no claim about D1 rollback.
// Rows D1 reports written per item insert; undefined reports every row.
let itemChanges: number | undefined;
let insertFailure: Error | undefined;
let storedList: List | undefined;
// What a read replica returns; by default it has caught up with the primary.
let replicaList: () => List | undefined;
// D1's meta.served_by_primary for a read through the replica session.
let replicaServedByPrimary: boolean | undefined;
let storedLists: List[];
let cacheWrite: Promise<void>;
const background: Promise<unknown>[] = [];
// Inserts resolve to D1's run() result: no rows, only `meta.changes`.
const insertListing = mock(
  async (_row: { label: string; title: string; itemCount: number }) => ({
    meta: { changes: 1 },
  })
);
const insertItems = mock(
  async (rows: { listingLabel: string; value: string }[]) => {
    if (insertFailure) throw insertFailure;
    return { meta: { changes: itemChanges ?? rows.length } };
  }
);
// A single-list read is raw SQL through db.run, which resolves to D1's
// result: rows (items as a JSON array) plus metadata.
const d1Result = (list: List | undefined, servedByPrimary?: boolean) => ({
  results: list
    ? [
        {
          label: list.label,
          title: list.title,
          items: JSON.stringify(list.items.map(({ value }) => value)),
        },
      ]
    : [],
  meta: { served_by_primary: servedByPrimary },
});
const primaryRun = mock(async () => d1Result(storedList, true));
const findMany = mock(async () => storedLists);
const replicaRun = mock(async () =>
  d1Result(replicaList(), replicaServedByPrimary)
);
const getReadDb = mock(() => ({ run: replicaRun }));
const getDb = mock(() => ({
  // Statements are built eagerly by the mocks, so a batch just awaits them.
  batch: async (queries: Promise<unknown>[]) => Promise.all(queries),
  insert: (table: unknown) => {
    if (table === listings) return { values: insertListing };
    if (table === items) return { values: insertItems };
    throw new Error("Unexpected insertion table");
  },
  run: primaryRun,
  query: { listings: { findMany } },
}));
const cacheGet = mock(async (_label: string): Promise<unknown> => null);
const cacheSet = mock(
  (_label: string, _value: unknown, _ttlSeconds: number) => cacheWrite
);
const cacheDelete = mock(async (..._labels: string[]) => {});
const cacheGetMany = mock(async (labels: string[]): Promise<unknown[]> =>
  labels.map(() => null)
);
mock.module("../../src/db/client", () => ({ getDb, getReadDb }));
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
    primaryRun,
    findMany,
    replicaRun,
    getReadDb,
    getDb,
    cacheGet,
    cacheSet,
    cacheDelete,
    cacheGetMany,
  ])
    boundary.mockClear();
  itemChanges = undefined;
  insertFailure = undefined;
  storedList = undefined;
  storedLists = [];
  replicaList = () => storedList;
  replicaServedByPrimary = false;
  cacheWrite = Promise.resolve();
  background.length = 0;
});

test("lone surrogates are stored and returned as U+FFFD, one each", async () => {
  // Accepted by the shared draft contract (JSON escapes can produce them),
  // but UTF-8 storage can't hold them.
  const draft = {
    title: "Odd \uD800 title",
    items: [
      { value: "pair 😀 kept" },
      { value: "high \uD83D, low \uDE00" },
      { value: "\uDC00\uD800" },
    ],
  };
  const created = await caller.create(draft);
  const expected = {
    title: "Odd \uFFFD title",
    items: [
      { value: "pair 😀 kept" },
      { value: "high \uFFFD, low \uFFFD" },
      { value: "\uFFFD\uFFFD" },
    ],
  };
  expect(created).toEqual({ label: created.label, ...expected });
  expect(insertListing).toHaveBeenCalledWith({
    label: created.label,
    title: expected.title,
    itemCount: 3,
  });
  expect(insertItems).toHaveBeenCalledWith(
    expected.items.map(({ value }) => ({ listingLabel: created.label, value }))
  );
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

test("creation preserves insertion values and order under a fresh label", async () => {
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
  itemChanges = 1;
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
  expect(getReadDb).not.toHaveBeenCalled();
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
  replicaList = () => undefined;
  storedList = fresh;
  await expect(caller.get({ label: "new0000000000000" })).resolves.toEqual(
    fresh
  );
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
  expect(getReadDb).not.toHaveBeenCalled();
  expect(background).toEqual([]);
});

test("a list served by a lagging replica is cached only as the primary has it", async () => {
  const label = "stale00000000000";
  const fromReplica = { label, title: "Old", items: [{ value: "A" }] };
  // Deleted on the primary; the replica has not caught up yet.
  replicaList = () => fromReplica;
  await expect(caller.get({ label })).resolves.toEqual(fromReplica);
  await Promise.all(background);
  expect(cacheSet).not.toHaveBeenCalled();

  // Edited since: KV gets the primary's version, not the replica's.
  storedList = { label, title: "New", items: [] };
  await caller.get({ label });
  await Promise.all(background);
  expect(cacheSet.mock.calls).toEqual([
    [listCacheKey(label), storedList, expect.any(Number)],
  ]);
});

test("a cached list under another label is not served", async () => {
  const label = "mine000000000000";
  storedList = { label, title: "Mine", items: [{ value: "M" }] };
  cacheGet.mockImplementationOnce(async () => ({
    label: "theirs0000000000",
    title: "Theirs",
    items: [{ value: "T" }],
  }));
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(caller.get({ label })).resolves.toEqual(storedList);
    await Promise.all(background);
    expect(cacheSet).toHaveBeenCalledWith(
      listCacheKey(label),
      storedList,
      expect.any(Number)
    );
  } finally {
    log.mockRestore();
  }
});

test("featured lists missing from KV are read whole from the primary", async () => {
  const candidate = (label: string) => ({
    id: 1,
    label,
    title: `Ranked ${label}`,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  });
  const [full, empty, deleted, cached] = [
    "full000000000000",
    "empty00000000000",
    "deleted000000000",
    "cached0000000000",
  ];
  cacheGet.mockImplementationOnce(async () =>
    [full, empty, deleted, cached].map(candidate)
  );
  const cachedList = { label: cached, title: "From KV", items: [] };
  cacheGetMany.mockImplementationOnce(async (keys: string[]) =>
    keys.map((key) => (key === listCacheKey(cached) ? cachedList : null))
  );
  storedLists = [
    { label: full, title: "Full", items: [{ value: "1" }, { value: "2" }] },
    { label: empty, title: "Empty", items: [] },
  ];

  const featured = await caller.getFeatured();
  await Promise.all(background);

  // Only the primary is asked, once, and only for the lists KV lacked.
  expect(getReadDb).not.toHaveBeenCalled();
  expect(findMany).toHaveBeenCalledTimes(1);
  expect(featured[0]).toMatchObject({ label: full, title: "Full" });
  expect(
    Object.fromEntries(featured.map((list) => [list.label, list.items]))
  ).toEqual({
    [full]: [{ value: "1" }, { value: "2" }],
    [empty]: [],
    [cached]: [],
  });
  // A list the pool names but D1 lacks is neither shown nor cached as empty.
  expect(cacheSet.mock.calls.map(([key]) => key).sort()).toEqual(
    [listCacheKey(empty), listCacheKey(full)].sort()
  );
});

test("large lists are written in chunks and returned whole, in input order", async () => {
  const draft = {
    title: "Many",
    items: Array.from({ length: 120 }, (_, i) => ({ value: `Item ${i}` })),
  };
  const created = await caller.create(draft);
  expect(created).toEqual({ label: created.label, ...draft });
  expect(insertItems.mock.calls.map(([rows]) => rows.length)).toEqual([
    50, 50, 20,
  ]);
  expect(
    insertItems.mock.calls.flatMap(([rows]) => rows.map(({ value }) => value))
  ).toEqual(draft.items.map(({ value }) => value));
});

test("a miss the primary answered through the replica session is not re-checked", async () => {
  const label = "absent0000000000";
  replicaServedByPrimary = true;
  await expect(caller.get({ label })).resolves.toBeNull();
  expect(replicaRun).toHaveBeenCalledTimes(1);
  expect(getDb).not.toHaveBeenCalled();

  // Only an explicit true skips the confirmation.
  replicaServedByPrimary = undefined;
  await expect(caller.get({ label })).resolves.toBeNull();
  expect(primaryRun).toHaveBeenCalledTimes(1);
});

test("a list the primary served through the replica session is cached as read", async () => {
  const label = "direct0000000000";
  storedList = { label, title: "Direct", items: [{ value: "1" }] };
  replicaServedByPrimary = true;
  await expect(caller.get({ label })).resolves.toEqual(storedList);
  await Promise.all(background);
  expect(getDb).not.toHaveBeenCalled();
  expect(cacheSet).toHaveBeenCalledWith(
    listCacheKey(label),
    storedList,
    expect.any(Number)
  );
});
