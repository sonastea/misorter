import { Button, Transition } from "@headlessui/react";
import { Fragment, type RefObject, useId } from "react";

const dismissedKey = "misorter:sort-shortcut-tips-dismissed:v1";
let dismissedThisVisit = false;

/**
 * First sort, until dismissed. Touch screens never see it: CSS hides the
 * keyboard button and its callout there.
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

/** Keyboard button in the sort utilities, with a callout listing the keys. */
const SortShortcutTips = ({
  open,
  onToggle,
  onDismiss,
  buttonRef,
  calloutRef,
}: {
  open: boolean;
  onToggle: () => void;
  onDismiss: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  calloutRef: RefObject<HTMLElement | null>;
}) => {
  const calloutId = useId();
  return (
    <div className="sort-shortcuts">
      <Button
        ref={buttonRef}
        className="sort-utility"
        type="button"
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts (?)"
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
          className="sort-tipsCallout"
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
          <div className="sort-tipsActions">
            <p>
              Press <kbd className="sort-key">?</kbd> to reopen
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
