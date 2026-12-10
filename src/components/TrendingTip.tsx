import { Button } from "@headlessui/react";
import { type RefObject, useEffect, useRef, useState } from "react";

const discoveryKey = "misorter:trending-discovery-dismissed:v1";
let dismissedThisVisit = false;

/** Whether trending lists were opened (or the tip dismissed) before. */
export function trendingTipWasDismissed() {
  if (dismissedThisVisit) return true;
  try {
    return !!localStorage.getItem(discoveryKey);
  } catch {
    return false;
  }
}

/** Opening trending lists any way means the tip has done its job. */
export function rememberTrendingTipDismissal() {
  dismissedThisVisit = true;
  try {
    localStorage.setItem(discoveryKey, "true");
  } catch {
    // Keep dismissal in memory for this visit.
  }
}

/**
 * A one-time pointer to trending lists, on a later visit than the general
 * tips. The labelled Trending lists button says what it opens; this says
 * why to try it. It sits in the page flow below the editor, so it never
 * covers a control; Explore lists opens the dialog from that button.
 */
const TrendingTip = ({
  show,
  onExplore,
  toggleRef,
  returnFocusRef,
}: {
  show: boolean;
  onExplore: () => void;
  /** The Trending lists button; the dialog returns focus there. */
  toggleRef: RefObject<HTMLButtonElement | null>;
  /** Where focus goes when the tip is dismissed from inside. */
  returnFocusRef: RefObject<HTMLElement | null>;
}) => {
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!show || dismissed || trendingTipWasDismissed()) return;
    const timer = window.setTimeout(() => setVisible(true), 1000);
    return () => window.clearTimeout(timer);
  }, [show, dismissed]);

  const dismiss = () => {
    setDismissed(true);
    rememberTrendingTipDismissal();
  };

  if (!visible || !show || dismissed || trendingTipWasDismissed()) return null;
  return (
    <aside
      ref={panelRef}
      // A click inside focuses the panel so its Escape handler still runs.
      tabIndex={-1}
      className="usageTips-region"
      aria-label="Discover trending lists"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        dismiss();
        returnFocusRef.current?.focus();
      }}
    >
      <div className="usageTips-panel">
        <div role="status">
          <h2>Discover trending lists</h2>
          <p className="usageTips-lede">
            Pick a list and try ranking it yourself. They&rsquo;re always under
            Trending lists at the top of the page.
          </p>
        </div>
        <Button
          type="button"
          className="usageTips-close"
          aria-label="Dismiss trending lists tip"
          onClick={() => {
            dismiss();
            returnFocusRef.current?.focus();
          }}
        >
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="m6 6 12 12M6 18 18 6"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
            />
          </svg>
        </Button>
        <div className="usageTips-actions">
          <Button
            type="button"
            className="usageTips-done"
            onClick={() => {
              dismiss();
              // The dialog returns focus to the button that opens it.
              toggleRef.current?.focus();
              onExplore();
            }}
          >
            Explore lists
          </Button>
        </div>
      </div>
    </aside>
  );
};

export default TrendingTip;
