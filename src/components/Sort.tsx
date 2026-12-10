import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ListItem } from "src/routes/index";
import { deleteCookie, getCookie, setCookie } from "@utils/cookies";
import { trpc } from "@/utils/trpc";
import { useMutation } from "@tanstack/react-query";
import DownloadAsPng, {
  useResultsPngExport,
} from "@/components/DownloadAsPngButton";
import ConfirmModal from "./ConfirmModal";
import TwitchPollButton from "@/components/CreatePollButtonContainer";
import ShareLinkButton from "@/components/ShareLinkButton";
import { Button } from "@headlessui/react";
import { loadExport } from "@/utils/feature-loaders";
import { useFeatureRequest } from "@/hooks/useFeatureRequest";
import FeatureLoadStatus from "@/components/FeatureLoadStatus";
import ListPager from "@/components/ListPager";
import {
  type Decision,
  loadSortProgress,
  readSortProgressRevision,
  saveSortProgressGuarded,
  sortProgressKey,
  sortProgressLog,
  type SortProgress,
  type SortProgressBase,
  subscribeSortProgress,
} from "@/utils/sort-progress";
import SortHistory from "@/components/SortHistory";
import SortFullItems from "@/components/SortFullItems";
import SortShortcutTips, {
  rememberSortShortcutTipsDismissal,
  setSortShortcutsEnabled,
  shouldShowSortShortcutTips,
  SortShortcutHint,
  sortShortcutsEnabled,
} from "@/components/SortShortcutTips";

import {
  buildHistory,
  createSortEngine,
  decisionFlags,
  advance,
  rankResults,
  replay,
  type HistoryStep,
  type ResultRow,
  viewOf,
} from "@/utils/sort-engine";
import "@/styles/sort.css";

/** Result rows mounted at once; the whole ranking stays in memory. */
const RESULTS_PAGE = 100;

/**
 * The engine and log a session starts from (saved progress, or none), and
 * the save it was read from, so another tab's later save isn't overwritten
 * unseen.
 */
function startingPoint(size: number, progressKey: string, resume: boolean) {
  const { revision, progress: stored } = readSortProgressRevision(progressKey);
  const base: SortProgressBase = {
    revision,
    log: stored ? sortProgressLog(stored) : "",
  };
  const saved = resume ? loadSortProgress(progressKey) : null;
  const eng = saved && replay(size, saved.decisions);
  if (saved && eng) {
    // Redo steps must still fit after the applied ones. Without any, the
    // replay above already proved the log fits.
    const redoFits =
      saved.redo.length === 0 ||
      replay(size, [...saved.decisions, ...saved.redo]) !== null;
    return {
      eng,
      decisions: saved.decisions,
      redo: redoFits ? saved.redo : [],
      base,
    };
  }
  return { eng: createSortEngine(size), decisions: [], redo: [], base };
}

const describeProgress = (progress: SortProgress) =>
  progress.finished
    ? "finished"
    : `at Battle #${progress.battle} · ${progress.percent}% sorted`;

/**
 * The choice cards and their keys (arrows and WASD). DOM order is also tab
 * order: left, the middle column, then right.
 */
const choiceButtons = [
  { decision: "left", className: "sort-leftField", arrow: "Left", letter: "A" },
  { decision: "both", className: "sort-both", arrow: "Up", letter: "W" },
  { decision: "none", className: "sort-noOpinion", arrow: "Down", letter: "S" },
  {
    decision: "right",
    className: "sort-rightField",
    arrow: "Right",
    letter: "D",
  },
] as const;

const arrowGlyphs = { Left: "←", Up: "↑", Down: "↓", Right: "→" } as const;

/** Keyed by lowercased `KeyboardEvent.key`. */
const decisionKeys = new Map<string, Decision>(
  choiceButtons.flatMap(({ decision, arrow, letter }) => [
    [`arrow${arrow.toLowerCase()}`, decision],
    [letter.toLowerCase(), decision],
  ])
);

function isEditable(target: Element) {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

const interactive =
  "a[href], button, input, select, textarea, summary, [role='button'], [role='link'], [role='switch'], [role='checkbox'], [role='tab'], [role='menuitem'], [role='option']";

/**
 * Single-key shortcuts act only while focus rests on the page, the sort's
 * own text, or the sort's controls (marked `data-sort-keys`): never from an
 * unrelated control such as Share or Back (WCAG 2.1.4).
 */
const inShortcutScope = (target: Element) =>
  target === document.body ||
  target === document.documentElement ||
  target.closest("[data-sort-keys]") !== null ||
  target.closest(interactive) === null;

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
  // `reloaded`: restarted from the save on this device (another tab's).
  const [session, setSession] = useState({
    list: ogList,
    version: 0,
    reloaded: false,
  });
  if (session.list !== ogList) {
    setSession({ list: ogList, version: session.version + 1, reloaded: false });
  }
  const reloadSaved = () =>
    setSession((prev) => ({
      ...prev,
      version: prev.version + 1,
      reloaded: true,
    }));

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
      resume={resume || session.reloaded}
      onReloadSaved={reloadSaved}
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
  onReloadSaved,
}: {
  title: string;
  ogList: ListItem[];
  setStartSort: (value: boolean) => void;
  isLoggedIn: boolean;
  shareLabel?: string;
  sharePending: boolean;
  resume: boolean;
  /** Restart from the progress saved on this device. */
  onReloadSaved: () => void;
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
  // Steps after a jump back, redone in order until a different choice.
  const [redo, setRedo] = useState<readonly Decision[]>(start.redo);
  const [view, setView] = useState(() =>
    viewOf(start.eng, ogList, start.decisions)
  );
  const finishedSort = view.finished;
  const { option1, option2 } = view;
  const [goBack, setGoBack] = useState(false);
  const [backMessage, setBackMessage] = useState("");
  const [results, setResults] = useState<ResultRow[] | null>(() =>
    start.eng.finishFlag === 1 ? rankResults(start.eng, ogList) : null
  );
  // Save after every step. Undo keeps steps to redo, so a save is only ever
  // replaced; starting over leaves the old one until the first new choice.
  const progressSavedRef = useRef(false);
  // The save this session last read or wrote. Another tab sorting the same
  // list writes the same key; its progress is never replaced unasked.
  const baseRef = useRef(start.base);
  const [conflict, setConflict] = useState<{
    stored: SortProgress;
    revision: string;
  } | null>(null);
  const currentProgress = (): SortProgress => ({
    decisions: [...decisions],
    redo: [...redo],
    battle: view.num,
    percent: view.percent,
    finished: view.finished,
  });
  const save = (base: SortProgressBase) => {
    const result = saveSortProgressGuarded(
      progressKey,
      currentProgress(),
      base
    );
    progressSavedRef.current = result.status === "saved";
    if (result.status === "saved") {
      baseRef.current = result.base;
      setConflict(null);
    } else if (result.status === "conflict") {
      setConflict({ stored: result.stored, revision: result.revision });
    }
  };
  const saveStep = useEffectEvent(() => save(baseRef.current));
  useEffect(() => {
    if (decisions.length === 0 && redo.length === 0) return;
    // Nothing is written while the person chooses which progress to keep.
    if (conflict) {
      progressSavedRef.current = false;
      return;
    }
    saveStep();
  }, [decisions, redo, conflict]);
  // Another tab saved this list: ask before either side's progress is lost.
  const onStoredChange = useEffectEvent((key: string | null) => {
    if (key !== null && key !== progressKey) return;
    const { revision, progress } = readSortProgressRevision(progressKey);
    // Removed or unreadable: the next save here writes it again.
    if (revision === baseRef.current.revision || !progress) return;
    const log = sortProgressLog(progress);
    if (
      log === baseRef.current.log ||
      log === sortProgressLog({ decisions, redo })
    ) {
      baseRef.current = { revision, log };
      return;
    }
    // Nothing here to lose yet; the first choice asks instead.
    if (decisions.length === 0 && redo.length === 0) return;
    progressSavedRef.current = false;
    setConflict({ stored: progress, revision: revision! });
  });
  useEffect(() => subscribeSortProgress(onStoredChange), []);
  const keepThisTab = () => {
    if (!conflict) return;
    // Replaces exactly the save that was shown; a newer one asks again.
    save({
      revision: conflict.revision,
      log: sortProgressLog(conflict.stored),
    });
  };
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyId = useId();
  const tieNoteId = useId();
  // The pair shown and the choice made at every step of the log (applied
  // and redo), recorded as choices are made. Entries keep their identity
  // across undo and redo, so history rows don't re-render. A resumed log
  // is replayed once, when history is first opened.
  const [log, setLog] = useState<readonly HistoryStep[] | null>(() =>
    start.decisions.length + start.redo.length === 0 ? [] : null
  );
  const toggleHistory = () => {
    if (!historyOpen && log === null) {
      setLog(buildHistory(ogList, [...decisions, ...redo]));
    }
    setHistoryOpen(!historyOpen);
  };
  // The keys legend, on demand; the first-sort hint sits in the flow.
  const [tipsOpen, setTipsOpen] = useState(false);
  const [hintOpen, setHintOpen] = useState(shouldShowSortShortcutTips);
  const [shortcutsOn, setShortcutsOn] = useState(sortShortcutsEnabled);
  const headerRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const tipsButtonRef = useRef<HTMLButtonElement>(null);
  const tipsCalloutRef = useRef<HTMLElement>(null);
  const choiceButtonsRef = useRef<
    Partial<Record<Decision, HTMLButtonElement | null>>
  >({});
  // Cards show the start of a long item (bounded height, so the other
  // choices stay in reach); the full text opens in a dialog.
  const labelsRef = useRef<Partial<Record<Decision, HTMLElement | null>>>({});
  const [clamped, setClamped] = useState({ left: false, right: false });
  const [fullItemsOpen, setFullItemsOpen] = useState(false);
  useLayoutEffect(() => {
    const { left, right } = labelsRef.current;
    const cut = (label: HTMLElement | null | undefined) =>
      !!label && label.scrollHeight > label.clientHeight + 1;
    const measure = () => {
      const next = { left: cut(left), right: cut(right) };
      setClamped((prev) =>
        prev.left === next.left && prev.right === next.right ? prev : next
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const label of [left, right]) if (label) observer.observe(label);
    return () => observer.disconnect();
  }, [option1, option2]);
  useEffect(() => headerRef.current?.focus(), []);

  const choose = (decision: Decision) => {
    const eng = engineRef.current;
    if (eng.finishFlag !== 0) return;
    // The legend overlaps the cards, and the hint has done its job.
    if (tipsOpen) closeTips();
    if (hintOpen) dismissHint();
    const finished = advance(eng, decisionFlags[decision]);
    setDecisions((prev) => [...prev, decision]);
    // Repeating the next redo step keeps the rest; anything else replaces it.
    const sameAsRedo = redo[0] === decision;
    setRedo((prev) => (prev[0] === decision ? prev.slice(1) : []));
    if (log && !sameAsRedo) {
      setLog([
        ...log.slice(0, decisions.length),
        { left: option1, right: option2, decision },
      ]);
    }
    setView(viewOf(eng, ogList, [...decisions, decision]));
    if (finished) {
      // Rank once; later renders (share, export) reuse the rows.
      setResults(rankResults(eng, ogList));
      // The choice cards go away with the battle; "Ranking complete" takes
      // focus and is announced.
      headerRef.current?.focus();
    }
  };

  /**
   * Move to the battle after `step` decisions, backwards or forwards along
   * the log. Nothing is lost: steps past it stay available to redo.
   */
  const jumpTo = (step: number) => {
    const all = [...decisions, ...redo];
    if (step < 0 || step > all.length || step === decisions.length) return;
    const applied = all.slice(0, step);
    const eng = replay(ogList.length, applied);
    if (!eng) return; // Prefixes of a replayable log always replay.
    engineRef.current = eng;
    setDecisions(applied);
    setRedo(all.slice(step));
    setView(viewOf(eng, ogList, applied));
    if (eng.finishFlag === 1) {
      setResults(rankResults(eng, ogList));
    } else if (finishedSort) {
      // The results unmount; don't strand focus that was inside them.
      if (document.activeElement?.closest(".sort-resultsContainer")) {
        headerRef.current?.focus();
      }
      setResults(null);
    }
  };
  const canUndo = decisions.length > 0;
  const canRedo = redo.length > 0;
  const undo = () => jumpTo(decisions.length - 1);
  const redoStep = () => jumpTo(decisions.length + 1);

  const dismissHint = () => {
    rememberSortShortcutTipsDismissal();
    setHintOpen(false);
  };
  const closeTips = () => {
    // The callout unmounts; return focus to the button that owns it.
    if (tipsCalloutRef.current?.contains(document.activeElement)) {
      tipsButtonRef.current?.focus();
    }
    setTipsOpen(false);
  };
  const toggleTips = () => {
    if (tipsOpen) {
      closeTips();
      return;
    }
    // They found the keys; the hint can go.
    if (hintOpen) dismissHint();
    setTipsOpen(true);
  };
  const changeShortcuts = (enabled: boolean) => {
    setSortShortcutsEnabled(enabled);
    setShortcutsOn(enabled);
  };

  // Mirror the pointer press on the button a shortcut chose.
  const flash = (decision: Decision) => {
    const button = choiceButtonsRef.current[decision];
    if (!button) return;
    if (!button.hasAttribute("data-pressed")) {
      button.setAttribute("data-pressed", "");
      return;
    }
    // A repeated press restarts the running animations in place, without
    // forcing a style and layout flush to retrigger them.
    for (const animation of button.getAnimations({ subtree: true })) {
      if (!(animation instanceof CSSAnimation)) continue;
      animation.currentTime = 0;
      animation.play();
    }
  };

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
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

    if (key === "escape" && tipsOpen && !command && !event.shiftKey) {
      event.preventDefault();
      closeTips();
      return;
    }
    // Everything else can be turned off, and never acts from an unrelated
    // control.
    if (!shortcutsOn) return;
    const inTips = target.closest(".sort-shortcuts") !== null;
    if (!inTips && !inShortcutScope(target)) return;

    // "?" needs Shift on most layouts, so it's checked before Shift is refused.
    if (key === "?" && !command) {
      event.preventDefault();
      toggleTips();
      return;
    }
    // The legend's own controls keep their keys.
    if (inTips) return;

    // R redoes; Shift+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y also do, as in most
    // editors. Ctrl/Cmd+R stays the browser's reload.
    if (
      (key === "r" && !command && !event.shiftKey) ||
      (key === "z" && event.shiftKey) ||
      (key === "y" && event.ctrlKey && !event.shiftKey)
    ) {
      if (!canRedo) return;
      event.preventDefault();
      redoStep();
      return;
    }

    // Leave browser and OS shortcuts alone; only Ctrl/Cmd+Z is ours (undo).
    if (event.shiftKey) return;
    if (command && key !== "z") return;

    if (key === "h" && !command) {
      event.preventDefault();
      toggleHistory();
      return;
    }

    if (key === "z" || key === "backspace") {
      if (!canUndo) return;
      event.preventDefault();
      undo();
      return;
    }

    const decision = decisionKeys.get(key);
    if (decision === undefined || finishedSort) return;
    event.preventDefault();
    // Someone sorting by keyboard doesn't need the keyboard introduction.
    rememberSortShortcutTipsDismissal();
    setHintOpen(false);
    flash(decision);
    choose(decision);
  });

  useEffect(() => {
    document.addEventListener("keydown", onShortcut);
    return () => document.removeEventListener("keydown", onShortcut);
  }, []);

  const goBackConfirmation = () => {
    setBackMessage(
      decisions.length + redo.length === 0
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
      <div
        className="sort-container"
        ref={containerRef}
        data-shortcuts={shortcutsOn ? undefined : "off"}
        data-finished={finishedSort || undefined}
      >
        {goBack && (
          <ConfirmModal
            title="Go back to the list?"
            message={backMessage}
            cancelLabel="Keep ranking"
            confirmLabel="Back to list"
            onCancel={() => setGoBack(false)}
            onConfirm={() => setStartSort(false)}
            open={goBack}
          />
        )}
        {conflict && (
          <ConfirmModal
            title="This list was ranked in another tab too"
            message={`The other tab is ${describeProgress(conflict.stored)}; this one is ${describeProgress(currentProgress())}. Only the one you choose stays saved on this device.`}
            cancelLabel="Keep this tab’s"
            confirmLabel="Use the other tab’s"
            onCancel={keepThisTab}
            onConfirm={onReloadSaved}
            open
            required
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
          {finishedSort ? (
            <>
              <strong className="sort-headerTitle">Ranking complete</strong>
              <br />
              {decisions.length === 1
                ? "1 battle"
                : `${decisions.length.toLocaleString()} battles`}
            </>
          ) : (
            <>
              Battle #{view.num}
              <br />
              {view.percent}% sorted.
              <span className="sr-only">{`${option1} versus ${option2}`}</span>
            </>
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
            enabled={shortcutsOn}
            onToggle={toggleTips}
            onDismiss={closeTips}
            onEnabledChange={changeShortcuts}
            buttonRef={tipsButtonRef}
            calloutRef={tipsCalloutRef}
          />
        </div>
        {!finishedSort && (
          <p className="sort-prompt">
            <span className="sort-promptQuestion">Which do you prefer?</span>{" "}
            <span className="sort-promptNote" id={tieNoteId}>
              Both and No opinion each count as a tie.
            </span>
          </p>
        )}
        {!finishedSort &&
          choiceButtons.map(({ decision, className, arrow, letter }) => (
            <Button
              key={decision}
              ref={(button: HTMLButtonElement | null) => {
                choiceButtonsRef.current[decision] = button;
              }}
              type="button"
              className={className}
              data-clamped={
                (decision === "left" || decision === "right") &&
                clamped[decision]
                  ? ""
                  : undefined
              }
              data-sort-keys
              aria-describedby={
                decision === "both" || decision === "none"
                  ? tieNoteId
                  : undefined
              }
              aria-keyshortcuts={
                shortcutsOn ? `Arrow${arrow} ${letter}` : undefined
              }
              onClick={() => choose(decision)}
              onAnimationEnd={(event) =>
                event.currentTarget.removeAttribute("data-pressed")
              }
            >
              <span
                ref={(label: HTMLElement | null) => {
                  labelsRef.current[decision] = label;
                }}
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
                <kbd className="sort-key">{arrowGlyphs[arrow]}</kbd>
                <kbd className="sort-key">{letter}</kbd>
              </span>
            </Button>
          ))}
        <div
          className="sort-steps"
          role="group"
          aria-label="Steps"
          data-sort-keys
        >
          <Button
            className="sort-step"
            type="button"
            aria-label="Undo last choice"
            title={shortcutsOn ? "Undo last choice (Z)" : "Undo last choice"}
            aria-keyshortcuts={
              shortcutsOn ? "Z Backspace Control+Z Meta+Z" : undefined
            }
            aria-disabled={!canUndo}
            onClick={undo}
          >
            <svg
              className="sort-step-icon"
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
          <Button
            className="sort-step"
            type="button"
            aria-label="Redo choice"
            title={shortcutsOn ? "Redo choice (R)" : "Redo choice"}
            aria-keyshortcuts={
              shortcutsOn
                ? "R Shift+Z Control+Shift+Z Meta+Shift+Z Control+Y"
                : undefined
            }
            aria-disabled={!canRedo}
            onClick={redoStep}
          >
            <svg
              className="sort-step-icon"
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
                d="m15 14 5-5-5-5m5 5H9.5a5.5 5.5 0 0 0 0 11H13"
              />
            </svg>
            Redo
            <kbd className="sort-key" aria-hidden="true">
              R
            </kbd>
          </Button>
          <Button
            className="sort-step"
            type="button"
            title={shortcutsOn ? "Battle history (H)" : "Battle history"}
            aria-keyshortcuts={shortcutsOn ? "H" : undefined}
            aria-expanded={historyOpen}
            aria-controls={historyOpen ? historyId : undefined}
            onClick={toggleHistory}
          >
            <svg
              className="sort-step-icon"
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
                d="M4 6h16M4 12h16M4 18h10"
              />
            </svg>
            History
            <kbd className="sort-key" aria-hidden="true">
              H
            </kbd>
          </Button>
          {(clamped.left || clamped.right) && !finishedSort && (
            <Button
              className="sort-step"
              type="button"
              aria-haspopup="dialog"
              onClick={() => setFullItemsOpen(true)}
            >
              <svg
                className="sort-step-icon"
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
                  d="M4 6h16M4 10h16M4 14h16M4 18h9"
                />
              </svg>
              Show full items
            </Button>
          )}
        </div>
        {fullItemsOpen && (
          <SortFullItems
            left={option1}
            right={option2}
            onClose={() => setFullItemsOpen(false)}
          />
        )}
        {hintOpen && shortcutsOn && !finishedSort && (
          <SortShortcutHint onDismiss={dismissHint} />
        )}
        {historyOpen && (
          <SortHistory
            id={historyId}
            steps={log ?? []}
            current={decisions.length}
            finished={finishedSort}
            onJump={jumpTo}
          />
        )}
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
          progress={{ decisions, redo }}
          onClose={() => setExportOpen(false)}
        />
      )}

      {finishedSort && results && <Results title={title} rows={results} />}
    </div>
  );
};

/**
 * The finished ranking. It opens expanded every time (the ranking is what
 * the screen is for); "Hide ranking" tucks the table away for now. A plain
 * button rather than Headless UI's Disclosure, which would split into a
 * chunk outside the homepage graph that the Sort retry can't cache-bust. The page
 * and the PNG export job live here, outside the collapsible table, so
 * reopening returns to the same page and can't start a second export.
 */
const Results = ({ title, rows }: { title: string; rows: ResultRow[] }) => {
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(true);
  const panelId = useId();
  const pngExport = useResultsPngExport(rows, title);
  const start = page * RESULTS_PAGE;
  const ties = useMemo(
    () =>
      rows.some((row, index) => index > 0 && rows[index - 1].rank === row.rank),
    [rows]
  );
  return (
    <section className="sort-resultsContainer" aria-label="Ranking">
      <DownloadAsPng job={pngExport} count={rows.length}>
        <Button
          className="sort-resultsToggle"
          data-sort-keys
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          <svg
            className="sort-resultsToggleIcon"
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
              d="m6 9 6 6 6-6"
            />
          </svg>
          {open ? "Hide ranking" : "Show ranking"}
        </Button>
      </DownloadAsPng>
      {/* Kept mounted while hidden, so the button always names its panel. */}
      <div id={panelId} className="sort-resultsBody" hidden={!open}>
        {ties && (
          <p className="sort-resultsNote">Items with the same number tied.</p>
        )}
        <table className="sort-resultsTable">
          <caption className="sr-only">Ranking results</caption>
          <thead className="sort-resultsHeaderContainer">
            <tr>
              <th className="sort-resultsHeader">rank</th>
              <th className="sort-resultsHeader">options</th>
            </tr>
          </thead>
          <tbody>
            {rows
              .slice(start, start + RESULTS_PAGE)
              .map(({ id, rank, value }) => (
                <tr key={id} className="sort-itemRow">
                  <td className="sort-leftItemRow">{rank}</td>
                  <td className="sort-rightItemRow">{value}</td>
                </tr>
              ))}
          </tbody>
        </table>
        <ListPager
          label="results"
          page={page}
          pageSize={RESULTS_PAGE}
          count={rows.length}
          onPage={setPage}
        />
      </div>
    </section>
  );
};

export default Sort;
