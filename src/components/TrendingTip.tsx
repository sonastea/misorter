import { Icon, closePath } from "@/components/Icon";
import { tipDismissal } from "@/utils/tip-dismissal";
import { Button } from "@/components/ui/button";
import { type RefObject, useEffect, useState } from "react";

export const trendingTip = tipDismissal(
  "misorter:trending-discovery-dismissed:v1",
  Boolean
);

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

  useEffect(() => {
    if (!show || dismissed || trendingTip.isDismissed()) return;
    const timer = window.setTimeout(() => setVisible(true), 1000);
    return () => window.clearTimeout(timer);
  }, [show, dismissed]);

  const dismiss = () => {
    setDismissed(true);
    trendingTip.dismiss();
  };

  if (!visible || !show || dismissed || trendingTip.isDismissed()) return null;
  return (
    <aside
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
          variant="ghost"
          size="icon"
          className="usageTips-close"
          aria-label="Dismiss trending lists tip"
          onClick={() => {
            dismiss();
            returnFocusRef.current?.focus();
          }}
        >
          <Icon path={closePath} />
        </Button>
        <div className="usageTips-actions">
          <Button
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
