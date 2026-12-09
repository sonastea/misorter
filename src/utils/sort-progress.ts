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

type Store = { v: 1; entries: Record<string, StoredEntry> };

const storageKey = "misorter:sort-progress:v1";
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

function readStore(): Store {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(storageKey) ?? "null"
    );
    if (
      parsed &&
      typeof parsed === "object" &&
      "v" in parsed &&
      parsed.v === 1 &&
      "entries" in parsed &&
      parsed.entries &&
      typeof parsed.entries === "object"
    ) {
      return parsed as Store;
    }
  } catch {
    // Unavailable or corrupt storage reads as empty.
  }
  return { v: 1, entries: {} };
}

function writeStore(store: Store) {
  try {
    if (Object.keys(store.entries).length === 0) {
      localStorage.removeItem(storageKey);
    } else {
      localStorage.setItem(storageKey, JSON.stringify(store));
    }
    return true;
  } catch {
    return false;
  }
}

function decodeDecisions(text: string): Decision[] | null {
  const decisions: Decision[] = [];
  for (const code of text) {
    const decision = decisionsByCode[code];
    if (!decision) return null;
    decisions.push(decision);
  }
  return decisions;
}

const encodeDecisions = (decisions: readonly Decision[]) =>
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

/** Cheap check so editors can skip hashing when nothing is saved. */
export function hasSortProgress() {
  return Object.keys(readStore().entries).length > 0;
}

export function loadSortProgress(key: string): SortProgress | null {
  const entry = readStore().entries[key];
  return entry ? decode(entry) : null;
}

/** Returns false when storage is unavailable or full. */
export function saveSortProgress(key: string, progress: SortProgress) {
  const store = readStore();
  store.entries[key] = {
    d: encodeDecisions(progress.decisions),
    ...(progress.redo.length > 0 && { r: encodeDecisions(progress.redo) }),
    n: progress.battle,
    p: progress.percent,
    f: progress.finished,
    t: Date.now(),
  };
  // Keep this list plus the most recently saved others.
  const others = Object.keys(store.entries)
    .filter((other) => other !== key)
    .sort((a, b) => (store.entries[b].t ?? 0) - (store.entries[a].t ?? 0));
  for (const stale of others.slice(MAX_SAVED_SORTS - 1)) {
    delete store.entries[stale];
  }
  return writeStore(store);
}

export function clearSortProgress(key: string) {
  const store = readStore();
  if (!(key in store.entries)) return;
  delete store.entries[key];
  writeStore(store);
}
