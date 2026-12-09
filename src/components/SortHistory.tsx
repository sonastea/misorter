import { Button } from "@headlessui/react";
import { useLayoutEffect, useRef, useState } from "react";
import type { HistoryStep } from "@/utils/sort-engine";
import type { Decision } from "@/utils/sort-progress";

/** Rows rendered on each side of "now" before "Show more" is needed. */
const PAGE = 100;

const picked: Record<Decision, (step: HistoryStep) => string> = {
  left: ({ left }) => `You picked ${left}.`,
  right: ({ right }) => `You picked ${right}.`,
  both: () => "You liked both.",
  none: () => "No opinion.",
};

const middle: Record<Decision, string> = {
  left: "vs",
  right: "vs",
  both: "Both",
  none: "No opinion",
};

/**
 * Every battle so far, like a chess move list. Rows before "now" are done;
 * rows after it are redo steps left by a jump back. Choosing any row returns
 * to that battle.
 */
const SortHistory = ({
  id,
  steps,
  current,
  finished,
  onJump,
}: {
  id: string;
  steps: readonly HistoryStep[];
  /** Number of steps applied; steps from here on can be redone. */
  current: number;
  finished: boolean;
  onJump: (step: number) => void;
}) => {
  const listRef = useRef<HTMLOListElement>(null);
  const nowRef = useRef<HTMLElement>(null);
  const [before, setBefore] = useState(PAGE);
  const [after, setAfter] = useState(PAGE);
  const first = Math.max(0, current - before);
  const last = Math.min(steps.length, current + after);
  const ties = steps
    .slice(0, current)
    .filter(
      ({ decision }) => decision === "both" || decision === "none"
    ).length;

  // Keep "now" in view inside the list without scrolling the page.
  useLayoutEffect(() => {
    const list = listRef.current;
    const now = nowRef.current;
    if (!list || !now) return;
    // The list is positioned, so offsets are measured from it.
    const top = now.offsetTop;
    if (top < list.scrollTop || top > list.scrollTop + list.clientHeight - 32) {
      list.scrollTop = top - list.clientHeight / 2;
    }
  }, [current, steps.length]);

  const nowMarker = (
    <span ref={nowRef} className="sort-historyNow" aria-current="step">
      {finished && current === steps.length ? "Finished" : "Now"}
    </span>
  );

  // Rows never move between renders (moving a node drops its focus), so the
  // "Now" divider lives inside the row it precedes.
  const row = (index: number) => {
    const step = steps[index];
    const done = index < current;
    const n = index + 1;
    return (
      <li
        key={index}
        className="sort-historyItem"
        data-state={done ? "done" : "redo"}
        data-latest={index === current - 1 || undefined}
      >
        {index === current && nowMarker}
        <Button
          type="button"
          className="sort-historyStep"
          onClick={() => onJump(index)}
          aria-label={`Battle ${n}: ${step.left} versus ${step.right}. ${picked[step.decision](step)} ${done ? "Go back to this battle." : "Redo up to this battle."}`}
        >
          <span className="sort-historyNum">{n}</span>
          <span
            className="sort-historyItemName"
            data-picked={step.decision === "left" || undefined}
            title={step.left}
          >
            {step.left}
          </span>
          <span className="sort-historyVerdict" data-decision={step.decision}>
            {middle[step.decision]}
          </span>
          <span
            className="sort-historyItemName"
            data-picked={step.decision === "right" || undefined}
            title={step.right}
          >
            {step.right}
          </span>
        </Button>
      </li>
    );
  };

  return (
    <section id={id} className="sort-history" aria-label="Sort history">
      <p className="sort-historySummary">
        <span>
          History · {current === 1 ? "1 battle" : `${current} battles`}
          {ties > 0 && ` · ${ties === 1 ? "1 tie" : `${ties} ties`}`}
          {current < steps.length && ` · ${steps.length - current} to redo`}
        </span>
      </p>
      {steps.length > 0 && (
        <ol ref={listRef} className="sort-historyList">
          {first > 0 && (
            <li className="sort-historyMore">
              <Button type="button" onClick={() => setBefore((n) => n + PAGE)}>
                Show earlier battles
              </Button>
            </li>
          )}
          {Array.from({ length: last - first }, (_, i) => row(first + i))}
          {current === steps.length && (
            <li className="sort-historyEnd">{nowMarker}</li>
          )}
          {last < steps.length && (
            <li className="sort-historyMore">
              <Button type="button" onClick={() => setAfter((n) => n + PAGE)}>
                Show later battles
              </Button>
            </li>
          )}
        </ol>
      )}
      {steps.length === 0 && (
        <p className="sort-historyEmpty">Your choices will show up here.</p>
      )}
    </section>
  );
};

export default SortHistory;
