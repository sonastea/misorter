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

function readEntry(key: string): StoredEntry | null {
  try {
    const entry = parse(localStorage.getItem(entryPrefix + key));
    return isObject(entry) ? (entry as StoredEntry) : null;
  } catch {
    // Unavailable storage reads as nothing saved.
    return null;
  }
}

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

export function loadSortProgress(key: string): SortProgress | null {
  const legacy = migrateLegacy();
  const entry = readEntry(key) ?? legacy?.entries[key];
  return entry ? decode(entry) : null;
}

/** Returns false when storage is unavailable or full. */
export function saveSortProgress(key: string, progress: SortProgress) {
  migrateLegacy();
  const entry: StoredEntry = {
    d: encodeDecisions(progress.decisions),
    ...(progress.redo.length > 0 && { r: encodeDecisions(progress.redo) }),
    n: progress.battle,
    p: progress.percent,
    f: progress.finished,
    t: Date.now(),
  };
  try {
    // A list already saved only replaces itself. A new one first makes
    // room: keep it plus the most recently saved others.
    const others = savedKeys().filter((other) => other !== key);
    if (others.length >= MAX_SAVED_SORTS && readEntry(key) === null) {
      const stale = others
        .map((other) => ({ other, t: readEntry(other)?.t ?? 0 }))
        .sort((a, b) => b.t - a.t)
        .slice(MAX_SAVED_SORTS - 1);
      for (const { other } of stale) {
        localStorage.removeItem(entryPrefix + other);
      }
    }
    localStorage.setItem(entryPrefix + key, JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}
