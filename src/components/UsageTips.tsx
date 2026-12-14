import { Icon, closePath } from "@/components/Icon";
import { tipDismissal } from "@/utils/tip-dismissal";
import { Button } from "@/components/ui/button";
import { type RefObject, useEffect } from "react";

export const quickTips = tipDismissal("misorter:usage-tips-dismissed:v1");

/**
 * First-visit tips, in the page flow below the editor so they never cover
 * a control.
 */
const UsageTips = ({
  onTour,
  onDismiss,
  returnFocusRef,
  panelRef,
}: {
  onTour: () => void;
  onDismiss: () => void;
  /** Where focus goes when the tips are dismissed from inside. */
  returnFocusRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLElement | null>;
}) => {
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      const returnFocus = panelRef.current?.contains(document.activeElement);
      onDismiss();
      if (returnFocus) returnFocusRef.current?.focus();
    };
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("keydown", handleEscape);
    };
  }, [onDismiss, returnFocusRef, panelRef]);

  const dismissAndReturnFocus = () => {
    onDismiss();
    returnFocusRef.current?.focus();
  };

  return (
    <aside
      ref={panelRef}
      // A click inside focuses the panel, so Escape still moves focus on.
      tabIndex={-1}
      className="usageTips-region"
      aria-label="Quick tips"
    >
      <div className="usageTips-panel">
        <div role="status">
          <h2>New to misorter?</h2>
          <p className="usageTips-lede">
            See how to turn a list of favorites into a personal ranking.
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="usageTips-close"
          aria-label="Dismiss quick tips"
          onClick={dismissAndReturnFocus}
        >
          <Icon path={closePath} />
        </Button>
        <div className="usageTips-actions">
          <Button
            className="usageTips-done"
            onClick={() => {
              // The invitation unmounts, so give the dialog a stable return target.
              returnFocusRef.current?.focus({ preventScroll: true });
              onTour();
            }}
            aria-haspopup="dialog"
          >
            Take a quick tour
          </Button>
        </div>
      </div>
    </aside>
  );
};

export default UsageTips;
