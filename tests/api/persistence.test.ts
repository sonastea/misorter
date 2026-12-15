/* eslint @typescript-eslint/no-unused-vars: ["error", { "argsIgnorePattern": "^_" }] -- Mock signatures retain storage arguments for call assertions. */
import type { RateLimit } from "@cloudflare/workers-types/index.ts";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { items, listings } from "../../src/db/schema";
import type { List } from "../../src/backend/router/listing";
import { setBindings } from "../../src/utils/bindings";
import { serializeNativeJson } from "../../src/utils/list-transfer/serialize";

// Mock external bindings/storage. The real tRPC validation and handlers run below.
// In particular, this batch stub makes no claim about D1 rollback.
// Rows D1 reports written per item insert; undefined reports every row.
let itemChanges: number | undefined;
let insertFailure: Error | undefined;
let storedList: List | undefined;
// What a read replica returns; by default it has caught up with the primary.
let replicaList: () => List | undefined;
// D1's meta.served_by_primary for a read through the replica session.
let replicaServedByPrimary: boolean | undefined;
let cacheWrite: Promise<void>;
const background: Promise<unknown>[] = [];
const limitCreate = mock<RateLimit["limit"]>(async () => ({ success: true }));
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
// The featured ranking query (raw SQL through db.all).
let rankedRows: unknown[] = [];
const rankAll = mock(async () => rankedRows);
const replicaRun = mock(async () =>
  d1Result(replicaList(), replicaServedByPrimary)
);
const getReadDb = mock(() => ({ run: replicaRun }));
// The check after a KV fill: which of the filled lists the primary still has.
const existenceCheck = mock(async () =>
  storedList ? [{ label: storedList.label }] : []
);
const select = () => ({
  from: () => ({ where: existenceCheck }),
});
const getDb = mock(() => ({
  // Statements are built eagerly by the mocks, so a batch just awaits them.
  batch: async (queries: Promise<unknown>[]) => Promise.all(queries),
  insert: (table: unknown) => {
    if (table === listings) return { values: insertListing };
    if (table === items) return { values: insertItems };
    throw new Error("Unexpected insertion table");
  },
  run: primaryRun,
  all: rankAll,
  select,
}));
const cacheGet = mock(async (_label: string): Promise<unknown> => null);
const cacheSet = mock(
  (_label: string, _value: unknown, _ttlSeconds: number) => cacheWrite
);
const cacheDelete = mock(async (..._labels: string[]) => {});
mock.module("../../src/db/client", () => ({ getDb, getReadDb }));
mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: cacheGet,
    set: cacheSet,
    del: cacheDelete,
  }),
}));
const { listingRouter, listCacheKey, FEATURED_CANDIDATES_KEY } =
  await import("../../src/backend/router/listing");
const createCaller = (headers?: HeadersInit) =>
  listingRouter.createCaller({
    req: new Request("http://localhost/trpc", { headers }),
    resHeaders: new Headers(),
    waitUntil: (promise) => {
      background.push(promise);
    },
  });
const caller = createCaller();

beforeEach(() => {
  setBindings({ LIST_CREATE_LIMIT: { limit: limitCreate } });
  for (const boundary of [
    limitCreate,
    insertListing,
    insertItems,
    primaryRun,
    rankAll,
    replicaRun,
    getReadDb,
    getDb,
    existenceCheck,
    cacheGet,
    cacheSet,
    cacheDelete,
  ])
    boundary.mockClear();
  itemChanges = undefined;
  insertFailure = undefined;
  storedList = undefined;
  rankedRows = [];
  replicaList = () => storedList;
  replicaServedByPrimary = false;
  cacheWrite = Promise.resolve();
  background.length = 0;
});

afterEach(() => setBindings({}));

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
  expect(limitCreate).not.toHaveBeenCalled();
  expect(getDb).not.toHaveBeenCalled();
});

test.each([
  [2, 1],
  [100, 1],
  [101, 2],
  [1000, 10],
])(
  "denied creation of %i items charges %i units before D1",
  async (size, delta) => {
    limitCreate.mockResolvedValueOnce({ success: false });
    const visitor = createCaller({
      "CF-Connecting-IP": "203.0.113.1",
      "X-Forwarded-For": "198.51.100.1",
    });
    const [result] = await Promise.allSettled([
      visitor.create({
        title: "Rate limited",
        items: Array.from({ length: size }, () => ({ value: "Item" })),
      }),
    ]);
    expect(limitCreate.mock.calls).toEqual([[{ key: "203.0.113.1", delta }]]);
    expect(getDb).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: "rejected",
      reason: { code: "TOO_MANY_REQUESTS" },
    });
  }
);

test("creation preserves insertion values and order under a fresh label", async () => {
  const visitor = createCaller({
    "X-Forwarded-For": "198.51.100.1",
    "X-Real-IP": "192.0.2.1",
  });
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
  const second = await visitor.create(draft);
  expect(second.label).not.toBe(first.label);
  expect(limitCreate.mock.calls).toEqual([
    [{ key: "unknown", delta: 1 }],
    [{ key: "unknown", delta: 1 }],
  ]);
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

test("warm featured previews come from one KV read, keeping the top list first", async () => {
  const pool = Array.from({ length: 8 }, (_, i) => ({
    label: `list${i}`.padEnd(16, "0"),
    title: `Title ${i}`,
    itemCount: i + 2,
    preview: [`First ${i}`, `Second ${i}`],
  }));
  cacheGet.mockImplementationOnce(async () => pool);
  const featured = await caller.getFeatured();
  // One KV read, no other KV call and no D1 call.
  expect(cacheGet.mock.calls).toEqual([[FEATURED_CANDIDATES_KEY]]);
  expect(cacheSet).not.toHaveBeenCalled();
  expect(cacheDelete).not.toHaveBeenCalled();
  expect(background).toEqual([]);
  expect(getDb).not.toHaveBeenCalled();
  expect(getReadDb).not.toHaveBeenCalled();
  expect(featured).toHaveLength(5);
  expect(featured[0]).toEqual(pool[0]);
  expect(new Set(featured.map(({ label }) => label)).size).toBe(5);
  for (const list of featured) expect(pool).toContainEqual(list);
});

test("a pool in an older shape is re-ranked from the primary and replaced", async () => {
  // The v1 pool: candidates without previews.
  cacheGet.mockImplementationOnce(async () => [
    {
      id: 1,
      label: "old0000000000000",
      title: "Old",
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    },
  ]);
  rankedRows = [
    { label: "new0000000000000", title: "New", itemCount: 1, preview: '["A"]' },
  ];
  const fresh = {
    label: "new0000000000000",
    title: "New",
    itemCount: 1,
    preview: ["A"],
  };
  await expect(caller.getFeatured()).resolves.toEqual([fresh]);
  await Promise.all(background);
  expect(cacheSet).toHaveBeenCalledWith(
    FEATURED_CANDIDATES_KEY,
    [fresh],
    expect.any(Number),
    { refreshedAt: expect.any(Number), source: "request" }
  );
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
  // The primary is only asked whether the list still exists after the put.
  expect(primaryRun).not.toHaveBeenCalled();
  expect(existenceCheck).toHaveBeenCalledTimes(1);
  expect(cacheDelete).not.toHaveBeenCalled();
  expect(cacheSet).toHaveBeenCalledWith(
    listCacheKey(label),
    storedList,
    expect.any(Number)
  );
});
