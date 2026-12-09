import { expect, test } from "bun:test";
import {
  advance,
  buildHistory,
  createSortEngine,
  decisionFlags,
  rankResults,
  readBattle,
  replay,
  viewOf,
  type SortEngine,
} from "../../src/utils/sort-engine";
import type { Decision } from "../../src/utils/sort-progress";

/** Seeded PRNG (mulberry32), so failures reproduce. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const listOf = (size: number) =>
  Array.from({ length: size }, (_, i) => ({ id: `id-${i}`, value: `${i}` }));

/** Runs a whole sort, answering each battle with `decide(left, right)`. */
function sortWith(
  size: number,
  decide: (left: number, right: number) => Decision
) {
  const list = listOf(size);
  const eng = createSortEngine(size);
  const decisions: Decision[] = [];
  while (eng.finishFlag === 0) {
    const { option1, option2 } = readBattle(eng, list);
    const decision = decide(Number(option1), Number(option2));
    decisions.push(decision);
    advance(eng, decisionFlags[decision]);
  }
  return { list, eng, decisions };
}

/** Worst-case comparisons for a merge sort of n items. */
const maxBattles = (n: number) => {
  const levels = Math.ceil(Math.log2(n));
  return n * levels - 2 ** levels + 1;
};

const snapshot = (eng: SortEngine) => structuredClone(eng);

test("ranks match a hidden order for every list size, within merge-sort bounds", () => {
  const next = random(1);
  for (let size = 2; size <= 40; size++) {
    const scores = Array.from({ length: size }, () => next());
    const { list, eng, decisions } = sortWith(size, (left, right) =>
      scores[left] > scores[right] ? "left" : "right"
    );
    const expected = [...list.keys()].sort((a, b) => scores[b] - scores[a]);
    const rows = rankResults(eng, list)!;
    expect(rows.map(({ value }) => Number(value))).toEqual(expected);
    expect(rows.map(({ rank }) => rank)).toEqual(list.map((_, i) => i + 1));
    expect(decisions.length).toBeLessThanOrEqual(maxBattles(size));
  }
});

test("ties from Both or No opinion share a dense rank", () => {
  const next = random(2);
  for (let size = 2; size <= 40; size++) {
    // Few distinct scores, so most lists have several ties.
    const scores = Array.from({ length: size }, () => Math.floor(next() * 4));
    const { list, eng } = sortWith(size, (left, right) =>
      scores[left] > scores[right]
        ? "left"
        : scores[left] < scores[right]
          ? "right"
          : next() < 0.5
            ? "both"
            : "none"
    );
    const distinct = [...new Set(scores)].sort((a, b) => b - a);
    for (const { value, rank } of rankResults(eng, list)!) {
      expect(rank).toBe(distinct.indexOf(scores[Number(value)]) + 1);
    }
  }
});

test("replaying any prefix rebuilds exactly the live engine", () => {
  const next = random(3);
  const choices: Decision[] = ["left", "both", "none", "right"];
  for (let size = 2; size <= 25; size++) {
    const live = createSortEngine(size);
    const decisions: Decision[] = [];
    expect(replay(size, [])).toEqual(snapshot(live));
    while (live.finishFlag === 0) {
      const decision = choices[Math.floor(next() * choices.length)];
      decisions.push(decision);
      advance(live, decisionFlags[decision]);
      expect(replay(size, decisions)).toEqual(snapshot(live));
    }
    // A log longer than the sort can't be replayed.
    expect(replay(size, [...decisions, "left"])).toBeNull();
  }
});

// Alpha..Delta answered None, Both, Left: the battles every browser test sees.
const abcd = ["Alpha", "Beta", "Gamma", "Delta"].map((value, i) => ({
  id: `id-${i}`,
  value,
}));
const abcdDecisions: Decision[] = ["none", "both", "left"];

test("history lists the pair shown in each battle and the choice", () => {
  expect(buildHistory(abcd, abcdDecisions)).toEqual([
    { left: "Gamma", right: "Delta", decision: "none" },
    { left: "Alpha", right: "Beta", decision: "both" },
    { left: "Alpha", right: "Gamma", decision: "left" },
  ]);
  // Decisions past the end of the sort are ignored.
  expect(buildHistory(abcd, [...abcdDecisions, "right"])).toHaveLength(3);
});

test("a finished view keeps the final pair for the poll", () => {
  const eng = replay(abcd.length, abcdDecisions)!;
  expect(viewOf(eng, abcd, abcdDecisions)).toEqual({
    num: 3,
    percent: 100,
    option1: "Alpha",
    option2: "Gamma",
    finished: true,
  });
});

test("a 1,000-item list stays within its battle budget", () => {
  const next = random(6);
  const scores = Array.from({ length: 1_000 }, () => next());
  const { decisions } = sortWith(1_000, (left, right) =>
    scores[left] > scores[right] ? "left" : "right"
  );
  expect(decisions.length).toBeLessThanOrEqual(maxBattles(1_000));
  const start = performance.now();
  expect(replay(1_000, decisions)?.finishFlag).toBe(1);
  // Undo replays the whole log; it must stay instant at the item limit.
  expect(performance.now() - start).toBeLessThan(250);
});
