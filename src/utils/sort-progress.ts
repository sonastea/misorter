/**
 * Sort progress saved on this device, so a reload, a closed tab or Back
 * doesn't lose the battles already fought. The sort engine is
 * deterministic, so the input list plus the decisions so far rebuild it
 * exactly; only the decisions are stored.
 *
 * Kept out of the Sort chunk: Setup reads it to offer "Resume" before the
 * sorter has loaded.
 */

/**
 * What the person picked in one battle. "both" and "none" rank as ties, but
 * the decision log keeps them apart.
 */
export type Decision = "left" | "both" | "none" | "right";

export type SortProgress = {
  decisions: Decision[];
  /**
   * Steps after a jump back in history, kept for redo until a different
   * choice replaces them.
   */
  redo: Decision[];
  /** The battle on screen when saved, for the resume prompt. */
  battle: number;
  percent: number;
  finished: boolean;
};

type StoredEntry = {
  /** One character per decision; see `codes`. */
  d: string;
  /** Redo steps, same encoding; absent when there are none. */
  r?: string;
  n: number;
  p: number;
  f: boolean;
  /** Last saved, for evicting the oldest entries. */
  t: number;
};

/**
 * Each list's progress has its own key, so a battle rewrites only its own
 * list (a few KB), never every saved list, and tabs sorting different
 * lists never overwrite each other.
 */
const entryPrefix = "misorter:sort-progress:v2:";
/** The first format: every list in one value. Migrated on first use. */
const legacyKey = "misorter:sort-progress:v1";
type LegacyStore = { v: 1; entries: Record<string, StoredEntry> };

/** Lists kept; at most ~9 KB each (1,000 items is ~9,000 battles). */
export const MAX_SAVED_SORTS = 10;

const codes: Record<Decision, string> = {
  left: "l",
  both: "b",
  none: "n",
  right: "r",
};
const decisionsByCode: Record<string, Decision> = {
  l: "left",
  b: "both",
  n: "none",
  r: "right",
};

/** cyrb53: a fast 53-bit string hash; collisions are not a practical risk. */
function hash(text: string) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Identifies a list by its items in order (decisions refer to positions).
 * The title is left out, so renaming a list keeps its progress.
 */
export function sortProgressKey(values: readonly string[]) {
  return `${values.length}:${hash(JSON.stringify(values))}`;
}

/**
 * One letter per decision (l, b, n, r): the compact form saved on this
 * device and written into exported Misorter JSON. Null on any other letter.
 */
export function decodeDecisions(text: string): Decision[] | null {
  const decisions: Decision[] = [];
  for (const code of text) {
    const decision = decisionsByCode[code];
    if (!decision) return null;
    decisions.push(decision);
  }
  return decisions;
}

export const encodeDecisions = (decisions: readonly Decision[]) =>
  decisions.map((decision) => codes[decision]).join("");

function decode(entry: StoredEntry): SortProgress | null {
  if (typeof entry?.d !== "string") return null;
  const decisions = decodeDecisions(entry.d);
  const redo = typeof entry.r === "string" ? decodeDecisions(entry.r) : [];
  if (!decisions || !redo || decisions.length + redo.length === 0) return null;
  return {
    decisions,
    redo,
    battle: Number(entry.n) || 1,
    percent: Number(entry.p) || 0,
    finished: entry.f === true,
  };
}

function parse(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object";

/** The stored text of a list's entry, or null when there is none. */
function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(entryPrefix + key);
  } catch {
    // Unavailable storage reads as nothing saved.
    return null;
  }
}

function parseEntry(raw: string | null): StoredEntry | null {
  const entry = parse(raw);
  return isObject(entry) ? (entry as StoredEntry) : null;
}

const readEntry = (key: string) => parseEntry(readRaw(key));

/** Saved list keys, read from key names alone (no values parsed). */
function savedKeys() {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name?.startsWith(entryPrefix))
        keys.push(name.slice(entryPrefix.length));
    }
  } catch {
    // Unavailable storage has nothing saved.
  }
  return keys;
}

/** The legacy single-value store, if one is still present and readable. */
function readLegacy(): LegacyStore | null {
  try {
    const raw = localStorage.getItem(legacyKey);
    if (raw === null) return null;
    const parsed = parse(raw);
    if (isObject(parsed) && parsed.v === 1 && isObject(parsed.entries)) {
      return parsed as LegacyStore;
    }
    // Corrupt or foreign: it never could be read, so let it go.
    localStorage.removeItem(legacyKey);
  } catch {
    // Unavailable storage has no legacy store.
  }
  return null;
}

/**
 * Moves the legacy store into per-list keys, keeping whichever copy of a
 * list was saved last. The legacy value is removed only once every list
 * is copied; until then it is still read as a fallback.
 */
function migrateLegacy(): LegacyStore | null {
  const legacy = readLegacy();
  if (!legacy) return null;
  try {
    for (const [key, entry] of Object.entries(legacy.entries)) {
      if (!isObject(entry)) continue;
      const current = readEntry(key);
      if (current && (current.t ?? 0) >= (entry.t ?? 0)) continue;
      localStorage.setItem(entryPrefix + key, JSON.stringify(entry));
    }
    localStorage.removeItem(legacyKey);
    return null;
  } catch {
    return legacy;
  }
}

/** Cheap check so editors can skip hashing when nothing is saved. */
export function hasSortProgress() {
  const legacy = migrateLegacy();
  return (
    savedKeys().length > 0 ||
    (!!legacy && Object.keys(legacy.entries).length > 0)
  );
}

/** The newest readable checkpoint of the two, by when each was saved. */
function newest(a: StoredEntry | null, b: StoredEntry | undefined) {
  const first = a && decode(a);
  const second = isObject(b) ? decode(b) : null;
  if (!first || !second) return first ?? second;
  return (b!.t ?? 0) > (a!.t ?? 0) ? second : first;
}

export function loadSortProgress(key: string): SortProgress | null {
  const legacy = migrateLegacy();
  // Normally only the per-list entry exists. When a migration couldn't
  // write, the legacy copy may be the newer one.
  return newest(readEntry(key), legacy?.entries[key]);
}

/**
 * The decisions and redo steps of a save, as one string: two saves with the
 * same log hold the same progress, whenever they were written.
 */
export const sortProgressLog = (progress: {
  decisions: readonly Decision[];
  redo: readonly Decision[];
}) =>
  `${encodeDecisions(progress.decisions)}|${encodeDecisions(progress.redo)}`;

function toEntry(progress: SortProgress): StoredEntry {
  return {
    d: encodeDecisions(progress.decisions),
    ...(progress.redo.length > 0 && { r: encodeDecisions(progress.redo) }),
    n: progress.battle,
    p: progress.percent,
    f: progress.finished,
    t: Date.now(),
  };
}

const isQuotaError = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === "QuotaExceededError" ||
    // Older Firefox.
    error.name === "NS_ERROR_DOM_QUOTA_REACHED");

/** The other saved lists, oldest first. */
function othersByAge(key: string, keys = savedKeys()) {
  return keys
    .filter((other) => other !== key)
    .map((other) => ({ other, t: readEntry(other)?.t ?? 0 }))
    .sort((a, b) => a.t - b.t)
    .map(({ other }) => other);
}

/**
 * Writes one list's entry. Older lists are pruned only after the write
 * succeeds, so a failed write never costs a save. When storage is full, the
 * oldest others make room and the write is tried once more; if that fails
 * too, they are put back.
 */
function writeEntry(key: string, value: string) {
  const name = entryPrefix + key;
  try {
    localStorage.setItem(name, value);
  } catch (error) {
    // Storage that refuses every write (blocked or disabled) gains nothing
    // from removing saves, and couldn't take them back.
    if (!isQuotaError(error)) return false;
    const others = othersByAge(key);
    const over = others.length - (MAX_SAVED_SORTS - 1);
    // At the cap, the ones over it; otherwise the oldest, if any.
    const evict = others.slice(0, Math.max(over, Math.min(1, others.length)));
    if (evict.length === 0) return false;
    const removed: [string, string][] = [];
    try {
      for (const other of evict) {
        const raw = localStorage.getItem(entryPrefix + other);
        if (raw === null) continue;
        localStorage.removeItem(entryPrefix + other);
        removed.push([entryPrefix + other, raw]);
      }
      localStorage.setItem(name, value);
      return true;
    } catch {
      for (const [otherName, raw] of removed) {
        try {
          localStorage.setItem(otherName, raw);
        } catch {
          // Their space was just freed; there is nothing more to try.
        }
      }
      return false;
    }
  }
  // Keep this list plus the most recently saved others.
  try {
    const keys = savedKeys();
    if (keys.length <= MAX_SAVED_SORTS) return true;
    const others = othersByAge(key, keys);
    for (const other of others.slice(0, others.length - MAX_SAVED_SORTS + 1)) {
      localStorage.removeItem(entryPrefix + other);
    }
  } catch {
    // The save itself succeeded; pruning is retried on the next one.
  }
  return true;
}

/** Returns false when storage is unavailable or full. */
export function saveSortProgress(key: string, progress: SortProgress) {
  migrateLegacy();
  return writeEntry(key, JSON.stringify(toEntry(progress)));
}

/**
 * What a sorting session last read or wrote for its list: the stored text
 * (null when nothing was saved) and its log (`sortProgressLog`).
 */
export type SortProgressBase = { revision: string | null; log: string };

/** The save on this device for a list, with its exact stored text. */
export function readSortProgressRevision(key: string): {
  revision: string | null;
  progress: SortProgress | null;
} {
  migrateLegacy();
  const revision = readRaw(key);
  const entry = parseEntry(revision);
  return { revision, progress: entry && decode(entry) };
}

export type GuardedSave =
  | { status: "saved"; base: SortProgressBase }
  /** Another tab saved different progress since `base`; nothing written. */
  | { status: "conflict"; stored: SortProgress; revision: string }
  | { status: "failed" };

/**
 * Saves a session's progress unless another tab has saved different
 * progress for the same list since `base`, which would otherwise be
 * silently replaced. A save that was removed (evicted) or unreadable since
 * is simply written again.
 */
export function saveSortProgressGuarded(
  key: string,
  progress: SortProgress,
  base: SortProgressBase
): GuardedSave {
  migrateLegacy();
  const revision = readRaw(key);
  const entry = toEntry(progress);
  const log = `${entry.d}|${entry.r ?? ""}`;
  // Usually the previous save is our own. Decode only a changed revision.
  if (revision !== null && revision !== base.revision) {
    const previous = parseEntry(revision);
    const stored = previous && decode(previous);
    if (stored) {
      const storedLog = sortProgressLog(stored);
      if (storedLog !== base.log && storedLog !== log) {
        return { status: "conflict", stored, revision };
      }
    }
  }
  const value = JSON.stringify(entry);
  return writeEntry(key, value)
    ? { status: "saved", base: { revision: value, log } }
    : { status: "failed" };
}

/**
 * Calls `listener` when another tab changes saved progress: with the list's
 * key, or null when any list may have changed (storage cleared, or the
 * legacy store rewritten). Returns the unsubscribe function. Saves made in
 * this tab are not reported; the screen that made them already knows.
 */
export function subscribeSortProgress(
  listener: (key: string | null) => void
): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === legacyKey) listener(null);
    else if (event.key.startsWith(entryPrefix))
      listener(event.key.slice(entryPrefix.length));
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
