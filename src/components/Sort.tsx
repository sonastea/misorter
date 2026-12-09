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
import {
  type Decision,
  loadSortProgress,
  saveSortProgress,
  clearSortProgress,
  sortProgressKey,
} from "@/utils/sort-progress";
import {
  type BattleView,
  createSortEngine,
  decisionFlags,
  advance,
  rankResults,
  readBattle,
  replay,
  type ResultRow,
  viewOf,
} from "@/utils/sort-engine";
import SortShortcutTips, {
  rememberSortShortcutTipsDismissal,
  shouldShowSortShortcutTips,
} from "@/components/SortShortcutTips";

const DownloadAsPng = lazy(() => import("../components/DownloadAsPngButton"));

/** The engine and log a session starts from: saved progress, or none. */
function startingPoint(size: number, progressKey: string, resume: boolean) {
  const saved = resume ? loadSortProgress(progressKey) : null;
  const eng = saved && replay(size, saved.decisions);
  if (saved && eng) return { eng, decisions: saved.decisions };
  return { eng: createSortEngine(size), decisions: [] };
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

const Sort = ({
  title,
  ogList,
  setStartSort,
  shareLabel,
  sharePending,
  resume,
}: {
  title: string;
  ogList: ListItem[];
  setStartSort: (value: boolean) => void;
  shareLabel?: string;
  sharePending: boolean;
  /** Continue from progress saved for this exact list, if any. */
  resume: boolean;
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
      resume={resume}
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
  resume,
}: {
  title: string;
  ogList: ListItem[];
  setStartSort: (value: boolean) => void;
  isLoggedIn: boolean;
  shareLabel?: string;
  sharePending: boolean;
  resume: boolean;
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
  const [progressKey] = useState(() =>
    sortProgressKey(ogList.map(({ value }) => value))
  );
  const [start] = useState(() =>
    startingPoint(ogList.length, progressKey, resume)
  );
  const engineRef = useRef(start.eng);
  // Every decision in order; with the input list, it reproduces the sort.
  const [decisions, setDecisions] = useState<readonly Decision[]>(
    start.decisions
  );
  const [view, setView] = useState(() =>
    viewOf(start.eng, ogList, start.decisions)
  );
  const finishedSort = view.finished;
  const { option1, option2 } = view;
  const [goBack, setGoBack] = useState(false);
  const [backMessage, setBackMessage] = useState("");
  const [showResults, setShowResults] = useState(view.finished);
  const [results, setResults] = useState<ResultRow[] | null>(() =>
    start.eng.finishFlag === 1 ? rankResults(start.eng, ogList) : null
  );
  // Save after every decision. Starting over leaves the old save alone until
  // the first new choice replaces it; undoing back to nothing clears it.
  const savedRef = useRef(start.decisions.length > 0);
  const progressSavedRef = useRef(false);
  useEffect(() => {
    if (decisions.length === 0) {
      if (savedRef.current) clearSortProgress(progressKey);
      savedRef.current = false;
      progressSavedRef.current = false;
      return;
    }
    savedRef.current = true;
    progressSavedRef.current = saveSortProgress(progressKey, {
      decisions: [...decisions],
      battle: view.num,
      percent: view.percent,
      finished: view.finished,
    });
  }, [decisions, progressKey, view.num, view.percent, view.finished]);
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
    if (!eng) return; // A prefix of a replayable log always replays.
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
    setBackMessage(
      decisions.length === 0
        ? "You haven’t made any choices yet."
        : progressSavedRef.current
          ? "Your progress is saved on this device. Choose Resume to pick up where you left off, as long as the list stays the same."
          : "This browser couldn’t save your progress, so the battles done here will be lost."
    );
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
            message={backMessage}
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
