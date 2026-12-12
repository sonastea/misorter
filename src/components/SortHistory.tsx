import { Button } from "@/components/ui/button";
import {
  memo,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { HistoryStep } from "@/utils/sort-engine";
import type { Decision } from "@/utils/sort-progress";

/** Rows rendered on each side of "now" before "Show more" is needed. */
const PAGE = 100;
/** Rows mounted at most, however far the list is expanded. */
const MAX_ROWS = 300;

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

type RowProps = {
  step: HistoryStep;
  index: number;
  done: boolean;
  latest: boolean;
  /** The "Now" divider's text when it sits on this row. */
  now?: string;
  nowRef: RefObject<HTMLElement | null>;
  onJump: (step: number) => void;
};

const NowMarker = ({
  label,
  nowRef,
}: {
  label: string;
  nowRef: RefObject<HTMLElement | null>;
}) => (
  <span ref={nowRef} className="sort-historyNow" aria-current="step">
    {label}
  </span>
);

// Rows never move between renders (moving a node drops its focus), so the
// "Now" divider lives inside the row it precedes. Only the rows whose
// state changes re-render when the cursor moves or a choice is added.
const HistoryRow = memo(function HistoryRow({
  step,
  index,
  done,
  latest,
  now,
  nowRef,
  onJump,
}: RowProps) {
  const n = index + 1;
  return (
    <li
      className="sort-historyItem"
      data-state={done ? "done" : "redo"}
      data-latest={latest || undefined}
    >
      {now !== undefined && <NowMarker label={now} nowRef={nowRef} />}
      <Button
        variant="ghost"
        className="sort-historyStep"
        // A done row returns to its battle; a redo row redoes through its
        // own choice, so the first one after "now" redoes one step.
        onClick={() => onJump(done ? index : index + 1)}
        aria-label={`Battle ${n}: ${step.left} versus ${step.right}. ${picked[step.decision](step)} ${done ? "Go back to this battle." : "Redo through this battle."}`}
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
});

/**
 * Every battle so far, like a chess move list. Rows before "now" are done;
 * rows after it are redo steps left by a jump back. Choosing a done row
 * returns to that battle; choosing a redo row redoes up to and including it.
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
  // Stable for the memoized rows; always calls the latest handler.
  const onJumpRef = useRef(onJump);
  useLayoutEffect(() => {
    onJumpRef.current = onJump;
  });
  const jump = useCallback((step: number) => onJumpRef.current(step), []);
  // The window of rows shown, as offsets around "now". Showing more on one
  // side gives up rows on the other once MAX_ROWS are shown.
  const [range, setRange] = useState({ before: PAGE, after: PAGE });
  const first = Math.min(steps.length, Math.max(0, current - range.before));
  const last = Math.max(first, Math.min(steps.length, current + range.after));
  // Ties before each position, so moving "now" doesn't recount the log.
  const tiesBefore = useMemo(() => {
    const counts = new Uint32Array(steps.length + 1);
    steps.forEach(({ decision }, index) => {
      counts[index + 1] =
        counts[index] + (decision === "both" || decision === "none" ? 1 : 0);
    });
    return counts;
  }, [steps]);
  const ties = tiesBefore[Math.min(current, steps.length)];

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

  const nowLabel = finished && current === steps.length ? "Finished" : "Now";
  const rows = [];
  for (let index = first; index < last; index++) {
    rows.push(
      <HistoryRow
        key={index}
        step={steps[index]}
        index={index}
        done={index < current}
        latest={index === current - 1}
        now={index === current ? nowLabel : undefined}
        nowRef={nowRef}
        onJump={jump}
      />
    );
  }

  return (
    <section
      id={id}
      className="sort-history"
      aria-label="Sort history"
      // Battle keys still work from a history row.
      data-sort-keys
    >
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
              <Button
                variant="ghost"
                onClick={() =>
                  setRange(({ before, after }) => ({
                    before: before + PAGE,
                    after: Math.min(after, MAX_ROWS - before - PAGE),
                  }))
                }
              >
                Show earlier battles
              </Button>
            </li>
          )}
          {rows}
          {current === steps.length && last === steps.length && (
            <li>
              <NowMarker label={nowLabel} nowRef={nowRef} />
            </li>
          )}
          {last < steps.length && (
            <li className="sort-historyMore">
              <Button
                variant="ghost"
                onClick={() =>
                  setRange(({ before, after }) => ({
                    before: Math.min(before, MAX_ROWS - after - PAGE),
                    after: after + PAGE,
                  }))
                }
              >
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
