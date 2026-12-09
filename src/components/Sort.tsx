import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { ListItem } from "src/routes/index";
import { deleteCookie, getCookie, setCookie } from "@utils/cookies";
import { trpc } from "@/utils/trpc";
import { useMutation } from "@tanstack/react-query";
import DownloadAsPngSkeleton from "./DownloadAsPngSkeleton";
import ConfirmModal from "./ConfirmModal";
import TwitchPollButton from "@/components/CreatePollButtonContainer";
import ShareLinkButton from "@/components/ShareLinkButton";
import { Button } from "@headlessui/react";
import { loadExport } from "@/utils/feature-loaders";
import { useFeatureRequest } from "@/hooks/useFeatureRequest";
import FeatureLoadStatus from "@/components/FeatureLoadStatus";
import SortShortcutTips, {
  rememberSortShortcutTipsDismissal,
  shouldShowSortShortcutTips,
} from "@/components/SortShortcutTips";

const DownloadAsPng = lazy(() => import("../components/DownloadAsPngButton"));

type SortEngine = {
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
const createSortEngine = (size: number): SortEngine => {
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
type Flag = -1 | 0 | 1;

/**
 * What the person picked in one battle. "both" and "none" rank as ties, but
 * the decision log keeps them apart.
 */
export type Decision = "left" | "both" | "none" | "right";

const decisionFlags: Record<Decision, Flag> = {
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
function advance(eng: SortEngine, flag: Flag): boolean {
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
    eng.rec.fill(0);
    eng.nrec = 0;
  }

  if (eng.cmp1 < 0) {
    eng.finishFlag = 1;
    return true;
  }
  eng.numQuestion++;
  return false;
}

type BattleView = {
  num: number;
  percent: number;
  option1: string;
  option2: string;
  finished: boolean;
};

function readBattle(eng: SortEngine, list: ListItem[]): BattleView {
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

/** Undo rebuilds from the decision log; the engine is deterministic. */
function replay(size: number, decisions: readonly Decision[]): SortEngine {
  const eng = createSortEngine(size);
  for (const decision of decisions) advance(eng, decisionFlags[decision]);
  return eng;
}

/** Keyed by lowercased `KeyboardEvent.key`: arrows and WASD. */
const decisionKeys: Record<string, Decision> = {
  arrowleft: "left",
  a: "left",
  arrowup: "both",
  w: "both",
  arrowdown: "none",
  s: "none",
  arrowright: "right",
  d: "right",
};

/** DOM order is also tab order: left, the middle column, then right. */
const choiceButtons = [
  { decision: "left", className: "sort-leftField", hint: ["←", "A"] },
  { decision: "both", className: "sort-both", hint: ["↑", "W"] },
  { decision: "none", className: "sort-noOpinion", hint: ["↓", "S"] },
  { decision: "right", className: "sort-rightField", hint: ["→", "D"] },
] as const;

const choiceShortcuts: Record<Decision, string> = {
  left: "ArrowLeft A",
  both: "ArrowUp W",
  none: "ArrowDown S",
  right: "ArrowRight D",
};

function isEditable(target: Element) {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

type ResultRow = { id: string; rank: number; value: string };

/** Dense ranking: tied items (linked via `equal`) share a rank. */
function rankResults(eng: SortEngine, list: ListItem[]): ResultRow[] | null {
  const order = eng.lstMember[0];
  if (!order || order.length !== list.length) return null;
  const rows: ResultRow[] = [];
  let rank = 1;
  for (let i = 0; i < order.length; i++) {
    const item = list[order[i]];
    if (!item) {
      console.error(`Item not found at index ${order[i]}`);
      return null;
    }
    rows.push({ id: item.id, rank, value: item.value });
    if (i < order.length - 1 && eng.equal[order[i]] !== order[i + 1]) rank++;
  }
  return rows;
}

const Sort = ({
  title,
  ogList,
  setStartSort,
  shareLabel,
  sharePending,
}: {
  title: string;
  ogList: ListItem[];
  setStartSort: (value: boolean) => void;
  shareLabel?: string;
  sharePending: boolean;
}) => {
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(false);
  // Reset sort state on list replacement without remounting authentication.
  const [session, setSession] = useState({ list: ogList, version: 0 });
  if (session.list !== ogList) {
    setSession({ list: ogList, version: session.version + 1 });
  }

  let code: string | null = "";

  const validate = useCallback(async () => {
    const authorization = getCookie("Authorization");
    if (!authorization) return false;

    try {
      const data = await fetch("https://id.twitch.tv/oauth2/validate", {
        method: "GET",
        headers: {
          Authorization: authorization,
        },
      }).then((res) => res.json());
      if (data && data.user_id) {
        sessionStorage.setItem("twitch_user_id", data.user_id);
        return true;
      } else if (data.status === 401) {
        deleteCookie("Authorization", {
          secure: true,
          sameSite: "strict",
        });
        return false;
      }
    } catch (error) {
      console.error(error);
    }
    return null;
  }, []);

  useEffect(() => {
    if (!isLoggedIn && !sessionStorage.getItem("twitch_auth_code")) {
      let active = true;
      void validate().then((loggedIn) => {
        if (active && loggedIn !== null) setIsLoggedIn(loggedIn);
      });
      return () => {
        active = false;
      };
    }
  }, [isLoggedIn, validate]);

  if (typeof window !== "undefined" && sessionStorage) {
    code = sessionStorage.getItem("twitch_auth_code");
  }

  const exchangeCode = useMutation(
    trpc.twitch.exchangeCode.mutationOptions({
      onSuccess: (data) => {
        setCookie("Authorization", `Bearer ${data.accessToken}`, {
          secure: true,
          sameSite: "strict",
        });
        sessionStorage.removeItem("twitch_auth_code");
        setIsLoggedIn(true);
        void validate().then((loggedIn) => {
          if (loggedIn !== null) setIsLoggedIn(loggedIn);
        });
      },
      onError: (error) => {
        console.error(error);
      },
    })
  );

  useEffect(() => {
    // Secret stays server-side: the Worker exchanges the code with Twitch.
    if (code && !isLoggedIn) {
      exchangeCode.mutate({
        code,
        redirectUri: window.location.origin,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, isLoggedIn]);

  return (
    <SortSession
      title={title}
      key={session.version}
      ogList={ogList}
      setStartSort={setStartSort}
      isLoggedIn={isLoggedIn}
      shareLabel={shareLabel}
      sharePending={sharePending}
    />
  );
};

const SortSession = ({
  title,
  ogList,
  setStartSort,
  isLoggedIn,
  shareLabel,
  sharePending,
}: {
  title: string;
  ogList: ListItem[];
  setStartSort: (value: boolean) => void;
  isLoggedIn: boolean;
  shareLabel?: string;
  sharePending: boolean;
}) => {
  const [exportOpen, setExportOpen] = useState(false);
  const exporter = useFeatureRequest(loadExport);
  const ListExportDialog = exporter.module?.default;
  const exportDraft = useMemo(
    () => ({ title, items: ogList.map(({ value }) => ({ value })) }),
    [title, ogList]
  );
  const openExport = () => {
    void exporter.request(() => setExportOpen(true));
  };
  const [initialEngine] = useState(() => createSortEngine(ogList.length));
  const engineRef = useRef(initialEngine);
  // Every decision in order; with the input list, it reproduces the sort.
  const [decisions, setDecisions] = useState<readonly Decision[]>([]);
  const [view, setView] = useState(() => readBattle(initialEngine, ogList));
  const finishedSort = view.finished;
  const { option1, option2 } = view;
  const [goBack, setGoBack] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [results, setResults] = useState<ResultRow[] | null>(null);
  const [tipsOpen, setTipsOpen] = useState(false);
  const headerRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const tipsButtonRef = useRef<HTMLButtonElement>(null);
  const tipsCalloutRef = useRef<HTMLElement>(null);
  const choiceButtonsRef = useRef<
    Partial<Record<Decision, HTMLButtonElement | null>>
  >({});
  useEffect(() => headerRef.current?.focus(), []);
  useEffect(() => {
    // Let the first battle land before introducing the keys. Checked when the
    // timer fires: a keyboard choice before then means they already know.
    const timer = window.setTimeout(() => {
      if (shouldShowSortShortcutTips()) setTipsOpen(true);
    }, 600);
    return () => window.clearTimeout(timer);
  }, []);

  const showBattle = (next: BattleView) => {
    // The poll keeps offering the final pair once the ranking is complete.
    setView((prev) =>
      next.finished
        ? { ...next, option1: prev.option1, option2: prev.option2 }
        : next
    );
  };

  const choose = (decision: Decision) => {
    const eng = engineRef.current;
    if (eng.finishFlag !== 0) return;
    // The callout overlaps the cards; it has done its job once sorting starts.
    if (tipsOpen) closeTips();
    const finished = advance(eng, decisionFlags[decision]);
    setDecisions((prev) => [...prev, decision]);
    showBattle(readBattle(eng, ogList));
    if (finished) {
      setShowResults(true);
      // Rank once; later renders (share, export, toggle) reuse the rows.
      setResults(rankResults(eng, ogList));
    }
  };

  const canUndo = decisions.length > 0;
  const undo = () => {
    if (!canUndo) return;
    const previous = decisions.slice(0, -1);
    const eng = replay(ogList.length, previous);
    engineRef.current = eng;
    setDecisions(previous);
    showBattle(readBattle(eng, ogList));
    if (finishedSort) {
      setShowResults(false);
      setResults(null);
      // Results unmount; unless focus is on a sort control (e.g. Undo),
      // move it to the battle being revisited.
      if (!containerRef.current?.contains(document.activeElement)) {
        headerRef.current?.focus();
      }
    }
  };

  const closeTips = () => {
    rememberSortShortcutTipsDismissal();
    // The callout unmounts; return focus to the button that owns it.
    if (tipsCalloutRef.current?.contains(document.activeElement)) {
      tipsButtonRef.current?.focus();
    }
    setTipsOpen(false);
  };
  const toggleTips = () => {
    if (tipsOpen) closeTips();
    else setTipsOpen(true);
  };

  // Mirror the pointer press on the button a shortcut chose.
  const flash = (decision: Decision) => {
    const button = choiceButtonsRef.current[decision];
    if (!button) return;
    button.removeAttribute("data-pressed");
    void button.offsetWidth; // Restart the animation on repeated presses.
    button.setAttribute("data-pressed", "");
  };

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    if (goBack || exportOpen) return;
    const target = event.target;
    if (!(target instanceof Element) || isEditable(target)) return;
    // Popovers and dialogs render in portals outside the session; their own
    // keys (arrows, Backspace) must not choose or undo behind them.
    if (
      target !== document.body &&
      target !== document.documentElement &&
      !sessionRef.current?.contains(target)
    ) {
      return;
    }
    if (event.altKey) return;
    const key = event.key.toLowerCase();
    const command = event.metaKey || event.ctrlKey;

    // "?" needs Shift on most layouts, so it's checked before Shift is refused.
    if (key === "?" && !command) {
      event.preventDefault();
      toggleTips();
      return;
    }
    if (key === "escape" && tipsOpen && !command && !event.shiftKey) {
      event.preventDefault();
      closeTips();
      return;
    }

    // Leave browser and OS shortcuts alone; only Ctrl/Cmd+Z is ours (undo).
    if (event.shiftKey) return;
    if (command && key !== "z") return;

    if (key === "z" || key === "backspace") {
      if (!canUndo) return;
      event.preventDefault();
      undo();
      return;
    }

    const decision = decisionKeys[key];
    if (decision === undefined || finishedSort) return;
    event.preventDefault();
    // Someone sorting by keyboard doesn't need the keyboard introduction.
    rememberSortShortcutTipsDismissal();
    flash(decision);
    choose(decision);
  });

  useEffect(() => {
    document.addEventListener("keydown", onShortcut);
    return () => document.removeEventListener("keydown", onShortcut);
  }, []);

  const goBackConfirmation = () => {
    setGoBack(true);
  };

  const choiceLabels: Record<Decision, string> = {
    left: option1,
    both: "Both",
    none: "No opinion",
    right: option2,
  };

  return (
    <div className="sort-session" ref={sessionRef}>
      <div className="sort-container" ref={containerRef}>
        {goBack && (
          <ConfirmModal
            title="Would you like to return and edit the current list, or create a new one?"
            message="Any battles done will be lost."
            onCancel={() => setGoBack(false)}
            onConfirm={() => setStartSort(false)}
            open={goBack}
          />
        )}
        <button
          className="sort-back"
          type="button"
          onClick={goBackConfirmation}
          title="Back to the list"
        >
          ← Back
        </button>
        <div
          className="sort-gridHeader"
          ref={headerRef}
          tabIndex={-1}
          aria-live="polite"
        >
          Battle #{view.num}
          <br />
          {view.percent}% sorted.
          {!finishedSort && (
            <span className="sr-only">{`${option1} versus ${option2}`}</span>
          )}
        </div>
        <div className="sort-utilities" role="group" aria-label="List actions">
          <TwitchPollButton
            isLoggedIn={isLoggedIn}
            option1={option1}
            option2={option2}
          />
          <ShareLinkButton label={shareLabel} pending={sharePending} />
          <Button
            className="sort-utility"
            type="button"
            aria-label="Export input list"
            title="Export input list"
            aria-disabled={exporter.loading}
            onClick={openExport}
          >
            <svg
              className="sort-utility-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              aria-hidden="true"
              focusable="false"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 3v12m-5-5 5 5 5-5M5 16v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4"
              />
            </svg>
          </Button>
          <SortShortcutTips
            open={tipsOpen && !finishedSort}
            onToggle={toggleTips}
            onDismiss={closeTips}
            buttonRef={tipsButtonRef}
            calloutRef={tipsCalloutRef}
          />
        </div>
        {choiceButtons.map(({ decision, className, hint }) => (
          <Button
            key={decision}
            ref={(button: HTMLButtonElement | null) => {
              choiceButtonsRef.current[decision] = button;
            }}
            type="button"
            className={className}
            disabled={finishedSort}
            aria-keyshortcuts={choiceShortcuts[decision]}
            onClick={() => choose(decision)}
            onAnimationEnd={(event) =>
              event.currentTarget.removeAttribute("data-pressed")
            }
          >
            <span
              className="sort-choiceLabel"
              id={
                decision === "left"
                  ? "leftField"
                  : decision === "right"
                    ? "rightField"
                    : undefined
              }
            >
              {choiceLabels[decision]}
            </span>
            <span className="sort-keys" aria-hidden="true">
              {hint.map((label) => (
                <kbd key={label} className="sort-key">
                  {label}
                </kbd>
              ))}
            </span>
          </Button>
        ))}
        <Button
          className="sort-undo"
          type="button"
          aria-label="Undo last choice"
          title="Undo last choice (Z)"
          aria-keyshortcuts="Z Backspace Control+Z Meta+Z"
          aria-disabled={!canUndo}
          onClick={undo}
        >
          <svg
            className="sort-undo-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            aria-hidden="true"
            focusable="false"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11"
            />
          </svg>
          Undo
          <kbd className="sort-key" aria-hidden="true">
            Z
          </kbd>
        </Button>
      </div>

      <FeatureLoadStatus
        name="export"
        {...exporter}
        onCancel={exporter.cancel}
        onRetry={openExport}
      />
      {exportOpen && ListExportDialog && (
        <ListExportDialog
          draft={exportDraft}
          onClose={() => setExportOpen(false)}
        />
      )}

      {finishedSort && results && (
        <Results
          rows={results}
          showResults={showResults}
          onToggleResults={() => setShowResults((prev) => !prev)}
        />
      )}
    </div>
  );
};

const Results = ({
  rows,
  showResults,
  onToggleResults,
}: {
  rows: ResultRow[];
  showResults: boolean;
  onToggleResults: () => void;
}) => {
  return (
    <div className="sort-resultsContainer">
      <button
        className="sort-toggleResults"
        type="button"
        autoFocus
        aria-expanded={showResults}
        aria-controls="ResultsContainer"
        onClick={onToggleResults}
      >
        {showResults ? "Collapse results" : "Show results"}
      </button>
      {showResults && (
        <>
          <div id="ResultsContainer" className="sort-resultsContainer">
            <table className="sort-resultsTable">
              <caption className="sr-only">Ranking results</caption>
              <thead className="sort-resultsHeaderContainer">
                <tr>
                  <th className="sort-resultsHeader">rank</th>
                  <th className="sort-resultsHeader">options</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ id, rank, value }) => (
                  <tr key={id} className="sort-itemRow">
                    <td className="sort-leftItemRow">{rank}</td>
                    <td className="sort-rightItemRow">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Suspense fallback={<DownloadAsPngSkeleton />}>
            <DownloadAsPng />
          </Suspense>
        </>
      )}
    </div>
  );
};

export default Sort;
