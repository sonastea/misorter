import { useAnchoredPosition } from "@/hooks/useAnchoredPosition";
import { useDelayedDisclosure } from "@/hooks/useDelayedDisclosure";
import type { TouchEvent } from "react";

// Touches inside the open panel (tapping Copy, scrolling the preview) must
// not reach the trigger, whose touchstart handler would close the panel.
const stopTouch = (event: TouchEvent) => event.stopPropagation();

type Item = { id: number; value: string };

const Items = ({ items, count }: { items: Item[]; count: number }) => {
  const { open: showDropdown, close, handlers } = useDelayedDisclosure(200);
  const { anchorRef, panelRef } = useAnchoredPosition<HTMLSpanElement>(
    showDropdown,
    close
  );

  if (items.length === 0) {
    return <span>{count}</span>;
  }

  return (
    <span
      ref={anchorRef}
      className="adminDashboard-itemsTrigger"
      data-row-interactive="true"
      {...handlers}
    >
      <span className="adminDashboard-itemsCount">{count}</span>
      {showDropdown && (
        <div
          className="adminDashboard-popover adminDashboard-itemsDropdown"
          ref={panelRef}
          onTouchStart={stopTouch}
          onTouchEnd={stopTouch}
          onTouchCancel={stopTouch}
        >
          <div className="adminDashboard-itemsDropdownContent">
            {items.slice(0, 20).map((item, i) => (
              <div key={item.id} className="adminDashboard-itemRow">
                <span className="adminDashboard-itemIndex">{i + 1}.</span>
                <span className="adminDashboard-itemValue">{item.value}</span>
              </div>
            ))}
            {items.length > 20 && (
              <div className="adminDashboard-itemsMore">
                +{items.length - 20} more
              </div>
            )}
          </div>
        </div>
      )}
    </span>
  );
};

export default Items;
