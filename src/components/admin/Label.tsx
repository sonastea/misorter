import { useAnchoredPosition } from "@/hooks/useAnchoredPosition";
import { useDelayedDisclosure } from "@/hooks/useDelayedDisclosure";
import type { TouchEvent } from "react";

// Touches inside the open panel (tapping Copy, scrolling the preview) must
// not reach the trigger, whose touchstart handler would close the panel.
const stopTouch = (event: TouchEvent) => event.stopPropagation();

const Label = ({ label }: { label: string }) => {
  const {
    open: showTooltip,
    close,
    refocus,
    handlers,
  } = useDelayedDisclosure(300);
  const { anchorRef, panelRef } = useAnchoredPosition<HTMLSpanElement>(
    showTooltip,
    close
  );

  const handleCopy = async () => {
    await navigator.clipboard.writeText(label);
    close();
    refocus(anchorRef.current);
  };

  return (
    <span
      ref={anchorRef}
      className="adminDashboard-labelTrigger"
      data-row-interactive="true"
      {...handlers}
    >
      <span className="adminDashboard-labelText">{label}</span>
      {showTooltip && (
        <div
          className="adminDashboard-popover adminDashboard-labelTooltip"
          ref={panelRef}
          onTouchStart={stopTouch}
          onTouchEnd={stopTouch}
          onTouchCancel={stopTouch}
        >
          <button
            type="button"
            className="adminDashboard-labelCopyButton"
            onClick={handleCopy}
          >
            Copy label
          </button>
        </div>
      )}
    </span>
  );
};

export default Label;
