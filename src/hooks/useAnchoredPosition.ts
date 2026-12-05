import { useEffect, useLayoutEffect, useRef } from "react";

const VIEWPORT_PADDING = 8;
const MIN_PANEL_HEIGHT = 80;

/**
 * Positions a `position: fixed` panel next to its anchor, clamped to the
 * viewport and flipped above when there is more room there. Fixed positioning
 * lets the panel escape scroll containers (such as the listings table) while
 * staying a DOM child of its trigger, so hover/touch handlers keep working.
 *
 * Coordinates are written straight to the panel as CSS custom properties
 * (`--anchor-top`, `--anchor-left`, `--anchor-max-height`) plus
 * `data-placement`, so scrolling never re-renders React. The panel is hidden
 * (`data-anchor-hidden`) while its anchor is scrolled out of view, and
 * `onDismiss` fires on Escape or a pointer press outside the anchor.
 */
export function useAnchoredPosition<
  TAnchor extends HTMLElement,
  TPanel extends HTMLElement = HTMLDivElement,
>(open: boolean, onDismiss?: () => void) {
  const anchorRef = useRef<TAnchor | null>(null);
  const panelRef = useRef<TPanel | null>(null);
  const dismissRef = useRef(onDismiss);

  useEffect(() => {
    dismissRef.current = onDismiss;
  });

  useLayoutEffect(() => {
    if (!open) return;

    const update = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) return;

      const anchorRect = anchor.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = window.innerHeight;
      // Visible region = viewport intersected with any clipping scroll parent.
      const clip = anchor
        .closest<HTMLElement>("[data-anchor-clip]")
        ?.getBoundingClientRect();
      const anchorVisible =
        anchorRect.bottom > Math.max(0, clip?.top ?? 0) &&
        anchorRect.top < Math.min(viewportHeight, clip?.bottom ?? Infinity) &&
        anchorRect.right > Math.max(0, clip?.left ?? 0) &&
        anchorRect.left < Math.min(viewportWidth, clip?.right ?? Infinity);
      panel.toggleAttribute("data-anchor-hidden", !anchorVisible);

      const spaceBelow = viewportHeight - anchorRect.bottom - VIEWPORT_PADDING;
      const spaceAbove = anchorRect.top - VIEWPORT_PADDING;
      const placement =
        panel.offsetHeight <= spaceBelow || spaceBelow >= spaceAbove
          ? "below"
          : "above";
      const maxLeft = Math.max(
        VIEWPORT_PADDING,
        viewportWidth - panel.offsetWidth - VIEWPORT_PADDING
      );
      const left = Math.min(
        Math.max(VIEWPORT_PADDING, anchorRect.left),
        maxLeft
      );
      const top = placement === "below" ? anchorRect.bottom : anchorRect.top;
      const maxHeight = Math.max(
        MIN_PANEL_HEIGHT,
        placement === "below" ? spaceBelow : spaceAbove
      );

      panel.style.setProperty("--anchor-top", `${top}px`);
      panel.style.setProperty("--anchor-left", `${left}px`);
      panel.style.setProperty("--anchor-max-height", `${maxHeight}px`);
      panel.dataset.placement = placement;
    };

    const handlePointerDown = (event: PointerEvent) => {
      const anchor = anchorRef.current;
      if (
        anchor &&
        event.target instanceof Node &&
        anchor.contains(event.target)
      )
        return;
      dismissRef.current?.();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissRef.current?.();
    };

    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return { anchorRef, panelRef };
}
