import { beforeEach, expect, test } from "bun:test";
import {
  clearSortProgress,
  hasSortProgress,
  loadSortProgress,
  MAX_SAVED_SORTS,
  saveSortProgress,
  sortProgressKey,
  type SortProgress,
} from "../../src/utils/sort-progress";

const storageKey = "misorter:sort-progress:v1";

class MemoryStorage {
  data = new Map<string, string>();
  failWrites = false;
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new Error("QuotaExceededError");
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
  expect(JSON.parse(storage.getItem(storageKey)!).entries[key].d).toBe("lbnr");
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
  storage.setItem(
    storageKey,
    JSON.stringify({ v: 1, entries: { [key]: { d: "", n: 1, p: 0 } } })
  );
  expect(loadSortProgress(key)).toBeNull();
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
  const saved = JSON.parse(storage.getItem(storageKey)!).entries;
  expect(Object.keys(saved)).toHaveLength(MAX_SAVED_SORTS);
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
  storage.setItem(storageKey, "{not json");
  expect(hasSortProgress()).toBe(false);
  expect(loadSortProgress(key)).toBeNull();

  storage.setItem(storageKey, JSON.stringify({ v: 2, entries: {} }));
  expect(loadSortProgress(key)).toBeNull();

  storage.setItem(
    storageKey,
    JSON.stringify({ v: 1, entries: { [key]: { d: "lxr", n: 2 } } })
  );
  expect(loadSortProgress(key)).toBeNull();

  // Saving over corrupt data recovers.
  storage.setItem(storageKey, "{not json");
  expect(saveSortProgress(key, progress())).toBe(true);
  expect(loadSortProgress(key)).toEqual(progress());
});

test("clearing removes one list, and the storage key with the last", () => {
  const first = sortProgressKey(["a", "b"]);
  const second = sortProgressKey(["c", "d"]);
  saveSortProgress(first, progress());
  saveSortProgress(second, progress({ finished: true, percent: 100 }));
  clearSortProgress(first);
  expect(loadSortProgress(first)).toBeNull();
  expect(loadSortProgress(second)?.finished).toBe(true);
  clearSortProgress(second);
  expect(storage.getItem(storageKey)).toBeNull();
});

test("saving reports failure when storage refuses writes", () => {
  storage.failWrites = true;
  expect(saveSortProgress(sortProgressKey(["a", "b"]), progress())).toBe(false);
});
