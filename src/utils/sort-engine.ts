/**
 * The pairwise merge-sort engine behind Sort. Pure and deterministic: the
 * same list size and the same decisions always produce the same state, which
 * is what undo, redo, history and resume all rely on.
 */
import type { Decision } from "@/utils/sort-progress";

/** Anything with display text; the engine itself only sees positions. */
export type SortItem = { value: string };
type RankedItem = SortItem & { id: string };

/** The pair shown and the choice made in one battle. */
export type HistoryStep = { left: string; right: string; decision: Decision };

export type SortEngine = {
  lstMember: number[][];
  parent: number[];
  equal: number[];
  rec: number[];
  cmp1: number;
  cmp2: number;
  head1: number;
  head2: number;
  nrec: number;
  numQuestion: number;
  totalSize: number;
  finishSize: number;
  finishFlag: number;
};

// Thanks to https://biasorter.tumblr.com/ for the sorting algorithm.
// Split the input into halves until every member list has one item; merges
// then run from the last pair back to the root.
export const createSortEngine = (size: number): SortEngine => {
  const lstMember = [Array.from({ length: size }, (_, index) => index)];
  const parent = [-1];
  let totalSize = 0;
  for (let i = 0; i < lstMember.length; i++) {
    const members = lstMember[i];
    if (members.length < 2) continue;
    const mid = Math.ceil(members.length / 2);
    lstMember.push(members.slice(0, mid), members.slice(mid));
    parent.push(i, i);
    totalSize += members.length;
  }
  return {
    lstMember,
    parent,
    // equal[i] links item i to the item it tied with (-1: none).
    equal: new Array<number>(size + 1).fill(-1),
    rec: new Array<number>(size).fill(0),
    cmp1: lstMember.length - 2,
    cmp2: lstMember.length - 1,
    head1: 0,
    head2: 0,
    nrec: 0,
    numQuestion: 2, // Battle #1 is shown by the initial state.
    totalSize,
    finishSize: 0,
    finishFlag: 0,
  };
};

/** -1: left wins, 0: tie, 1: right wins. */
export type Flag = -1 | 0 | 1;

export const decisionFlags: Record<Decision, Flag> = {
  left: -1,
  both: 0,
  none: 0,
  right: 1,
};

// Append the chosen head and every item tied to it.
function addToRecWithEquals(eng: SortEngine, listIndex: 1 | 2) {
  const members = eng.lstMember[listIndex === 1 ? eng.cmp1 : eng.cmp2];
  const head = listIndex === 1 ? "head1" : "head2";
  do {
    eng.rec[eng.nrec++] = members[eng[head]++];
    eng.finishSize++;
  } while (eng.equal[eng.rec[eng.nrec - 1]] !== -1);
}

/** Apply one choice to the engine; returns true once the sort is complete. */
export function advance(eng: SortEngine, flag: Flag): boolean {
  if (flag < 0) {
    addToRecWithEquals(eng, 1);
  } else if (flag > 0) {
    addToRecWithEquals(eng, 2);
  } else {
    addToRecWithEquals(eng, 1);
    eng.equal[eng.rec[eng.nrec - 1]] = eng.lstMember[eng.cmp2][eng.head2];
    addToRecWithEquals(eng, 2);
  }

  const length1 = eng.lstMember[eng.cmp1].length;
  const length2 = eng.lstMember[eng.cmp2].length;
  // Once one side is exhausted, the rest of the other side follows in order.
  if (eng.head1 < length1 && eng.head2 === length2) {
    while (eng.head1 < length1) {
      eng.rec[eng.nrec++] = eng.lstMember[eng.cmp1][eng.head1++];
      eng.finishSize++;
    }
  } else if (eng.head1 === length1 && eng.head2 < length2) {
    while (eng.head2 < length2) {
      eng.rec[eng.nrec++] = eng.lstMember[eng.cmp2][eng.head2++];
      eng.finishSize++;
    }
  }

  // Both sides merged: store the result in the parent and move to the next pair.
  if (eng.head1 === length1 && eng.head2 === length2) {
    eng.lstMember[eng.parent[eng.cmp1]] = eng.rec.slice(0, length1 + length2);
    eng.lstMember.pop();
    eng.lstMember.pop();
    eng.cmp1 -= 2;
    eng.cmp2 -= 2;
    eng.head1 = 0;
    eng.head2 = 0;
    // Only rec[0..nrec) is live. The next merge overwrites each slot before
    // reading it, so resetting the cursor avoids clearing size slots per merge.
    eng.nrec = 0;
  }

  if (eng.cmp1 < 0) {
    eng.finishFlag = 1;
    return true;
  }
  eng.numQuestion++;
  return false;
}

export type BattleView = {
  num: number;
  percent: number;
  option1: string;
  option2: string;
  finished: boolean;
};

export function readBattle(
  eng: SortEngine,
  list: readonly SortItem[]
): BattleView {
  const finished = eng.finishFlag === 1;
  return {
    num: eng.numQuestion - 1,
    percent: Math.floor((eng.finishSize * 100) / eng.totalSize),
    option1: finished
      ? ""
      : "" + list[eng.lstMember[eng.cmp1][eng.head1]]?.value,
    option2: finished
      ? ""
      : "" + list[eng.lstMember[eng.cmp2][eng.head2]]?.value,
    finished,
  };
}

/**
 * Undo and resume rebuild from the decision log; the engine is
 * deterministic. Null when the log has more decisions than the sort takes.
 */
export function replay(
  size: number,
  decisions: readonly Decision[]
): SortEngine | null {
  const eng = createSortEngine(size);
  for (const decision of decisions) {
    if (eng.finishFlag !== 0) return null;
    advance(eng, decisionFlags[decision]);
  }
  return eng;
}

/**
 * The screen for an engine. A finished sort keeps offering its final pair
 * (the battle before the last decision) to the Twitch poll.
 */
export function viewOf(
  eng: SortEngine,
  list: readonly SortItem[],
  decisions: readonly Decision[]
): BattleView {
  const view = readBattle(eng, list);
  if (!view.finished) return view;
  const last = replay(list.length, decisions.slice(0, -1));
  if (!last) return view;
  const { option1, option2 } = readBattle(last, list);
  return { ...view, option1, option2 };
}

/** The pair shown and the choice made in each battle of a decision log. */
export function buildHistory(
  list: readonly SortItem[],
  decisions: readonly Decision[]
): HistoryStep[] {
  const eng = createSortEngine(list.length);
  const steps: HistoryStep[] = [];
  for (const decision of decisions) {
    if (eng.finishFlag !== 0) break;
    const { option1, option2 } = readBattle(eng, list);
    steps.push({ left: option1, right: option2, decision });
    advance(eng, decisionFlags[decision]);
  }
  return steps;
}

export type ResultRow = { id: string; rank: number; value: string };

/** Dense ranking: tied items (linked via `equal`) share a rank. */
export function rankResults(
  eng: SortEngine,
  list: readonly RankedItem[]
): ResultRow[] {
  // Once finished, the root member list holds every position in rank order.
  const order = eng.lstMember[0];
  const rows: ResultRow[] = [];
  let rank = 1;
  for (let i = 0; i < order.length; i++) {
    const item = list[order[i]];
    rows.push({ id: item.id, rank, value: item.value });
    if (i < order.length - 1 && eng.equal[order[i]] !== order[i + 1]) rank++;
  }
  return rows;
}
