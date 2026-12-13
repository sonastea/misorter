import { beforeEach, expect, test } from "bun:test";
import {
  hasSortProgress,
  loadSortProgress,
  MAX_SAVED_SORTS,
  readSortProgressRevision,
  saveSortProgress,
  saveSortProgressGuarded,
  sortProgressKey,
  sortProgressLog,
  type SortProgress,
  subscribeSortProgress,
} from "../../src/utils/sort-progress";

const legacyKey = "misorter:sort-progress:v1";
const prefix = "misorter:sort-progress:v2:";
const entryKey = (key: string) => prefix + key;
const savedKeys = () =>
  [...storage.data.keys()].filter((name) => name.startsWith(prefix));

class MemoryStorage {
  data = new Map<string, string>();
  reads: string[] = [];
  writes: string[] = [];
  failWrites = false;
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string) {
    this.reads.push(key);
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.writes.push(key);
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

let storage: MemoryStorage;
beforeEach(() => {
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
});

const progress = (overrides: Partial<SortProgress> = {}): SortProgress => ({
  decisions: ["left", "both", "none", "right"],
  redo: [],
  battle: 5,
  percent: 40,
  finished: false,
  ...overrides,
});

test("keys follow item content and order", () => {
  const key = sortProgressKey(["Alpha", "Beta"]);
  expect(sortProgressKey(["Alpha", "Beta"])).toBe(key);
  expect(sortProgressKey(["Beta", "Alpha"])).not.toBe(key);
  expect(sortProgressKey(["Alpha", "Beta", "Gamma"])).not.toBe(key);
  // Item boundaries matter, not just the joined text.
  expect(sortProgressKey(["AlphaBeta", ""])).not.toBe(key);
});

test("progress round-trips, keeping both and no opinion apart", () => {
  const key = sortProgressKey(["a", "b", "c"]);
  expect(hasSortProgress()).toBe(false);
  expect(saveSortProgress(key, progress())).toBe(true);
  expect(hasSortProgress()).toBe(true);
  expect(loadSortProgress(key)).toEqual(progress());
  // One character per decision.
  expect(JSON.parse(storage.getItem(entryKey(key))!).d).toBe("lbnr");
});

test("redo steps are kept, even when every step was taken back", () => {
  const key = sortProgressKey(["a", "b", "c"]);
  saveSortProgress(key, progress({ decisions: ["left"], redo: ["both"] }));
  expect(loadSortProgress(key)).toMatchObject({
    decisions: ["left"],
    redo: ["both"],
  });
  saveSortProgress(key, progress({ decisions: [], redo: ["left", "both"] }));
  expect(loadSortProgress(key)).toMatchObject({
    decisions: [],
    redo: ["left", "both"],
  });
  // No decisions and nothing to redo is not progress.
  storage.setItem(entryKey(key), JSON.stringify({ d: "", n: 1, p: 0 }));
  expect(loadSortProgress(key)).toBeNull();
});

test("autosave at capacity reads no other lists and keeps redo in the conflict log", () => {
  for (let i = 1; i < MAX_SAVED_SORTS; i++)
    saveSortProgress(`${i}`, progress());
  saveSortProgress("active", progress());
  const { revision } = readSortProgressRevision("active");
  storage.reads = [];
  const next = progress({ decisions: ["left"], redo: ["none", "right"] });
  const result = saveSortProgressGuarded("active", next, {
    revision,
    log: sortProgressLog(progress()),
  });
  expect(result).toMatchObject({
    status: "saved",
    base: { log: sortProgressLog(next) },
  });
  expect(storage.reads.filter((name) => name.startsWith(prefix))).toEqual([
    entryKey("active"),
  ]);
  expect(loadSortProgress("active")).toEqual(next);
});

test("only the most recently saved lists are kept", () => {
  const keys = Array.from({ length: MAX_SAVED_SORTS + 2 }, (_, i) =>
    sortProgressKey([`list ${i}`, "x"])
  );
  const realNow = Date.now;
  try {
    keys.forEach((key, i) => {
      Date.now = () => 1_000 + i;
      saveSortProgress(key, progress());
    });
    // Saving the oldest survivor again makes it the newest.
    Date.now = () => 5_000;
    saveSortProgress(keys[2], progress({ battle: 9 }));
    Date.now = () => 5_001;
    saveSortProgress(sortProgressKey(["newest", "x"]), progress());
  } finally {
    Date.now = realNow;
  }
  expect(loadSortProgress(keys[0])).toBeNull();
  expect(loadSortProgress(keys[1])).toBeNull();
  expect(loadSortProgress(keys[3])).toBeNull();
  expect(loadSortProgress(keys[2])?.battle).toBe(9);
  expect(loadSortProgress(keys[keys.length - 1])).not.toBeNull();
  expect(savedKeys()).toHaveLength(MAX_SAVED_SORTS);
});

test("a save made in the same millisecond is never the one evicted", () => {
  const realNow = Date.now;
  Date.now = () => 1_000;
  try {
    for (let i = 0; i <= MAX_SAVED_SORTS; i++) {
      const key = sortProgressKey([`same ${i}`, "x"]);
      saveSortProgress(key, progress());
      expect(loadSortProgress(key)).not.toBeNull();
    }
  } finally {
    Date.now = realNow;
  }
});

test("corrupt or foreign data reads as nothing saved", () => {
  const key = sortProgressKey(["a", "b"]);
  storage.setItem(legacyKey, "{not json");
  expect(hasSortProgress()).toBe(false);
  expect(loadSortProgress(key)).toBeNull();
  // An unreadable legacy store is dropped rather than read every time.
  expect(storage.getItem(legacyKey)).toBeNull();

  storage.setItem(legacyKey, JSON.stringify({ v: 2, entries: {} }));
  expect(loadSortProgress(key)).toBeNull();

  storage.setItem(entryKey(key), "{not json");
  expect(loadSortProgress(key)).toBeNull();
  storage.setItem(entryKey(key), JSON.stringify({ d: "lxr", n: 2 }));
  expect(loadSortProgress(key)).toBeNull();

  // Saving over corrupt data recovers.
  storage.setItem(entryKey(key), "{not json");
  expect(saveSortProgress(key, progress())).toBe(true);
  expect(loadSortProgress(key)).toEqual(progress());
});

test("a battle writes only its own list", () => {
  const keys = Array.from({ length: MAX_SAVED_SORTS }, (_, i) =>
    sortProgressKey([`list ${i}`, "x"])
  );
  keys.forEach((key) => saveSortProgress(key, progress()));
  const before = new Map(storage.data);
  storage.writes = [];
  saveSortProgress(keys[3], progress({ battle: 6 }));
  expect(storage.writes).toEqual([entryKey(keys[3])]);
  for (const [name, value] of before) {
    if (name !== entryKey(keys[3])) expect(storage.data.get(name)).toBe(value);
  }
});

test("the single-value store migrates to per-list entries", () => {
  const older = sortProgressKey(["old", "x"]);
  const both = sortProgressKey(["both", "x"]);
  storage.setItem(
    legacyKey,
    JSON.stringify({
      v: 1,
      entries: {
        [older]: { d: "lr", n: 3, p: 50, f: false, t: 10 },
        [both]: { d: "l", n: 2, p: 20, f: false, t: 10 },
      },
    })
  );
  // Another tab, already on the new format, saved this list later.
  storage.setItem(
    entryKey(both),
    JSON.stringify({ d: "lbn", n: 4, p: 60, f: false, t: 20 })
  );
  expect(hasSortProgress()).toBe(true);
  expect(storage.getItem(legacyKey)).toBeNull();
  expect(loadSortProgress(older)).toMatchObject({
    decisions: ["left", "right"],
    battle: 3,
  });
  expect(loadSortProgress(both)).toMatchObject({ battle: 4 });
});

test("a migration that can't write keeps the old store readable", () => {
  const key = sortProgressKey(["kept", "x"]);
  storage.setItem(
    legacyKey,
    JSON.stringify({
      v: 1,
      entries: { [key]: { d: "lr", n: 3, p: 50, f: false, t: 10 } },
    })
  );
  storage.failWrites = true;
  expect(hasSortProgress()).toBe(true);
  expect(loadSortProgress(key)).toMatchObject({ battle: 3 });
  expect(storage.getItem(legacyKey)).not.toBeNull();
  storage.failWrites = false;
  expect(loadSortProgress(key)).toMatchObject({ battle: 3 });
  expect(storage.getItem(legacyKey)).toBeNull();
});

test("saving reports failure when storage refuses writes", () => {
  storage.failWrites = true;
  expect(saveSortProgress(sortProgressKey(["a", "b"]), progress())).toBe(false);
});

test("a save that can't be written evicts nothing", () => {
  const keys = Array.from({ length: MAX_SAVED_SORTS }, (_, i) =>
    sortProgressKey([`kept ${i}`, "x"])
  );
  keys.forEach((key) => saveSortProgress(key, progress()));
  storage.failWrites = true;
  expect(saveSortProgress(sortProgressKey(["new", "x"]), progress())).toBe(
    false
  );
  for (const key of keys) expect(loadSortProgress(key)).not.toBeNull();
});

test("when storage is full, the oldest save makes room once", () => {
  const realNow = Date.now;
  const keys = Array.from({ length: 3 }, (_, i) =>
    sortProgressKey([`full ${i}`, "x"])
  );
  try {
    keys.forEach((key, i) => {
      Date.now = () => 1_000 + i;
      saveSortProgress(key, progress());
    });
  } finally {
    Date.now = realNow;
  }
  // Full until one entry is removed.
  const setItem = storage.setItem.bind(storage);
  let refusals = 1;
  storage.setItem = (key, value) => {
    if (refusals-- > 0) throw new DOMException("full", "QuotaExceededError");
    setItem(key, value);
  };
  const fresh = sortProgressKey(["fresh", "x"]);
  expect(saveSortProgress(fresh, progress())).toBe(true);
  expect(loadSortProgress(fresh)).not.toBeNull();
  expect(loadSortProgress(keys[0])).toBeNull();
  expect(loadSortProgress(keys[1])).not.toBeNull();

  // Still full after making room: what was removed is put back.
  refusals = 2;
  const before = new Map(storage.data);
  expect(saveSortProgress(sortProgressKey(["more", "x"]), progress())).toBe(
    false
  );
  expect(storage.data).toEqual(before);
});

test("a migration that can't write still reads the newest checkpoint", () => {
  const key = sortProgressKey(["newer", "x"]);
  storage.setItem(
    entryKey(key),
    JSON.stringify({ d: "l", n: 2, p: 10, f: false, t: 10 })
  );
  storage.setItem(
    legacyKey,
    JSON.stringify({
      v: 1,
      entries: { [key]: { d: "lrb", n: 4, p: 60, f: false, t: 20 } },
    })
  );
  storage.failWrites = true;
  expect(loadSortProgress(key)).toMatchObject({ battle: 4 });
  storage.failWrites = false;
  expect(loadSortProgress(key)).toMatchObject({ battle: 4 });
  expect(storage.getItem(legacyKey)).toBeNull();
});

test("a guarded save never replaces progress another tab saved", () => {
  const key = sortProgressKey(["tabs", "x"]);
  const start = readSortProgressRevision(key);
  expect(start).toEqual({ revision: null, progress: null });
  const mine = progress({ decisions: ["left"] });
  const first = saveSortProgressGuarded(key, mine, {
    revision: null,
    log: "",
  });
  if (first.status !== "saved") throw new Error(first.status);

  // Another tab moves ahead from the same save.
  const theirs = progress({ decisions: ["left", "right", "both"] });
  saveSortProgress(key, theirs);
  const next = progress({ decisions: ["left", "left"] });
  const second = saveSortProgressGuarded(key, next, first.base);
  expect(second).toMatchObject({ status: "conflict", stored: theirs });
  expect(loadSortProgress(key)).toEqual(theirs);

  // Choosing this tab's replaces exactly the save that was shown.
  if (second.status !== "conflict") return;
  const kept = saveSortProgressGuarded(key, next, {
    revision: second.revision,
    log: sortProgressLog(theirs),
  });
  expect(kept.status).toBe("saved");
  expect(loadSortProgress(key)).toEqual(next);
});

test("a guarded save goes ahead when nothing really diverged", () => {
  const key = sortProgressKey(["same", "x"]);
  const base = saveSortProgressGuarded(key, progress(), {
    revision: null,
    log: "",
  });
  if (base.status !== "saved") throw new Error(base.status);
  // Rewritten elsewhere with the same log (another tab adopted this one).
  saveSortProgress(key, progress({ battle: 5 }));
  expect(
    saveSortProgressGuarded(
      key,
      progress({ decisions: [...progress().decisions, "left"] }),
      base.base
    ).status
  ).toBe("saved");
  // Evicted elsewhere: simply written again.
  storage.removeItem(entryKey(key));
  expect(saveSortProgressGuarded(key, progress(), base.base).status).toBe(
    "saved"
  );
});

test("other tabs' saves are reported by list", () => {
  const target = new EventTarget();
  Object.defineProperty(globalThis, "window", {
    value: target,
    configurable: true,
  });
  try {
    const heard: (string | null)[] = [];
    const stop = subscribeSortProgress((key) => heard.push(key));
    const fire = (key: string | null) => {
      const event = new Event("storage") as Event & { key: string | null };
      event.key = key;
      target.dispatchEvent(event);
    };
    fire(entryKey("4:abc"));
    fire("misorter:theme");
    fire(legacyKey);
    fire(null);
    stop();
    fire(entryKey("4:abc"));
    expect(heard).toEqual(["4:abc", null, null]);
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
});
