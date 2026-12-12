import { Button, Field, Label, Switch, Transition } from "@headlessui/react";
import {
  Fragment,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
} from "react";

const dismissedKey = "misorter:sort-shortcut-tips-dismissed:v1";
const enabledKey = "misorter:sort-shortcuts:v1";
let dismissedThisVisit = false;

/**
 * First sort, until dismissed. Touch screens never see it: CSS hides the
 * keyboard button and the hint there.
 */
export function shouldShowSortShortcutTips() {
  if (dismissedThisVisit) return false;
  try {
    return localStorage.getItem(dismissedKey) !== "true";
  } catch {
    return true;
  }
}

/** Idempotent: every keyboard choice calls it, but storage is written once. */
export function rememberSortShortcutTipsDismissal() {
  if (dismissedThisVisit) return;
  dismissedThisVisit = true;
  try {
    localStorage.setItem(dismissedKey, "true");
  } catch {
    // Keep dismissal for this visit when browser storage is unavailable.
  }
}

let enabledThisVisit: boolean | undefined;

/** Single-key shortcuts are on unless turned off (WCAG 2.1.4). */
export function sortShortcutsEnabled() {
  if (enabledThisVisit !== undefined) return enabledThisVisit;
  try {
    return localStorage.getItem(enabledKey) !== "off";
  } catch {
    return true;
  }
}

export function setSortShortcutsEnabled(enabled: boolean) {
  enabledThisVisit = enabled;
  try {
    if (enabled) localStorage.removeItem(enabledKey);
    else localStorage.setItem(enabledKey, "off");
  } catch {
    // Kept for this visit when browser storage is unavailable.
  }
}

type Key = { label: string; name: string };
const key = (label: string, name = label): Key => ({ label, name });

const shortcuts: { keys: Key[]; action: string }[] = [
  { keys: [key("←", "Left arrow"), key("A")], action: "Pick left" },
  { keys: [key("→", "Right arrow"), key("D")], action: "Pick right" },
  { keys: [key("↑", "Up arrow"), key("W")], action: "Both" },
  { keys: [key("↓", "Down arrow"), key("S")], action: "No opinion" },
  { keys: [key("Z")], action: "Undo" },
  { keys: [key("R")], action: "Redo" },
  { keys: [key("H")], action: "History" },
];

/**
 * The first-sort introduction to the keys. It sits in the page's flow under
 * the steps, so it never covers a control (WCAG 2.4.11).
 */
export const SortShortcutHint = ({ onDismiss }: { onDismiss: () => void }) => (
  <aside className="sort-tipsHint" aria-label="Keyboard tip">
    <p>
      Choose with{" "}
      <span className="sort-tipsHintKeys" aria-hidden="true">
        {["←", "→", "↑", "↓"].map((arrow) => (
          <kbd key={arrow} className="sort-key">
            {arrow}
          </kbd>
        ))}
      </span>
      <span className="sr-only">the arrow keys</span> or{" "}
      <span className="sort-tipsHintKeys">
        {["A", "D", "W", "S"].map((letter) => (
          <kbd key={letter} className="sort-key">
            {letter}
          </kbd>
        ))}
      </span>
      . Press <kbd className="sort-key">?</kbd> for every key.
    </p>
    <Button type="button" className="sort-tipsHintDismiss" onClick={onDismiss}>
      Got it
    </Button>
  </aside>
);

/**
 * Keyboard button in the sort utilities, with a callout listing the keys
 * and the switch that turns them off. The callout closes once focus moves
 * past it, so it never hides the control that has focus.
 */
const SortShortcutTips = ({
  open,
  enabled,
  onToggle,
  onDismiss,
  onEnabledChange,
  buttonRef,
  calloutRef,
}: {
  open: boolean;
  enabled: boolean;
  onToggle: () => void;
  onDismiss: () => void;
  onEnabledChange: (enabled: boolean) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  calloutRef: RefObject<HTMLElement | null>;
}) => {
  const calloutId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  // Focus moving anywhere else (Tab from the callout, or from the page after
  // "?") closes it before it could cover what now has focus.
  const onFocusIn = useEffectEvent((event: FocusEvent) => {
    if (
      event.target instanceof Node &&
      !wrapperRef.current?.contains(event.target)
    ) {
      onDismiss();
    }
  });
  useEffect(() => {
    if (!open) return;
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [open]);
  return (
    <div className="sort-shortcuts" ref={wrapperRef}>
      <Button
        ref={buttonRef}
        className="sort-utility"
        type="button"
        aria-label="Keyboard shortcuts"
        title={enabled ? "Keyboard shortcuts (?)" : "Keyboard shortcuts"}
        aria-expanded={open}
        aria-controls={open ? calloutId : undefined}
        onClick={onToggle}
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
          <rect x="2.5" y="6" width="19" height="12" rx="2" />
          <path
            strokeLinecap="round"
            d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8"
          />
        </svg>
      </Button>
      <Transition show={open}>
        <aside
          ref={calloutRef}
          id={calloutId}
          // A click inside focuses the callout so Escape still reaches it.
          tabIndex={-1}
          className="tipCallout sort-tipsCallout"
          aria-label="Sort with your keyboard"
        >
          <h2>Sort with your keyboard</h2>
          <dl className="sort-tipsList">
            {shortcuts.map(({ keys, action }) => (
              <div key={action} className="sort-tipsItem">
                <dt className="sort-tipsKeys">
                  {keys.map(({ label, name }, index) => (
                    <Fragment key={label}>
                      {index > 0 && <span className="sr-only"> or </span>}
                      <kbd className="sort-key">
                        <span aria-hidden="true">{label}</span>
                        <span className="sr-only">{name}</span>
                      </kbd>
                    </Fragment>
                  ))}
                </dt>
                <dd>{action}</dd>
              </div>
            ))}
          </dl>
          <Field className="sort-tipsSwitch">
            <Label>Single-key shortcuts</Label>
            <Switch
              checked={enabled}
              onChange={onEnabledChange}
              className="sort-switch"
            >
              <span className="sort-switchThumb" aria-hidden="true" />
            </Switch>
          </Field>
          <div className="sort-tipsActions">
            <p>
              {enabled ? (
                <>
                  Press <kbd className="sort-key">?</kbd> to reopen
                </>
              ) : (
                "Keys do nothing while off"
              )}
            </p>
            <Button type="button" className="home-start" onClick={onDismiss}>
              Got it
            </Button>
          </div>
        </aside>
      </Transition>
    </div>
  );
};

export default SortShortcutTips;
