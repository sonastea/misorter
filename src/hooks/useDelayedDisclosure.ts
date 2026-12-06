import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";

export function useDelayedDisclosure(mouseDelay: number) {
  const [open, setOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const longPressRef = useRef(false);
  const escapedRef = useRef(false);
  const clear = () => {
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
  };
  const close = () => {
    clear();
    longPressRef.current = false;
    setOpen(false);
  };
  useEffect(() => clear, []);
  return {
    open,
    close,
    // Move focus back to the trigger without reopening its panel.
    refocus: (trigger: HTMLElement | null) => {
      escapedRef.current = true;
      trigger?.focus();
    },
    handlers: {
      onMouseEnter: () => {
        clear();
        timerRef.current = setTimeout(() => setOpen(true), mouseDelay);
      },
      onMouseLeave: (event: MouseEvent<HTMLElement>) => {
        // Keep the panel while keyboard focus is inside it.
        if (!event.currentTarget.contains(document.activeElement)) close();
      },
      onTouchStart: () => {
        close();
        timerRef.current = setTimeout(() => {
          longPressRef.current = true;
          setOpen(true);
        }, 500);
      },
      onTouchEnd: () => {
        clear();
        if (!longPressRef.current) setOpen(false);
      },
      onTouchCancel: close,
      // Keyboard: open on visible focus, close on Escape or when focus leaves.
      tabIndex: 0,
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (
          event.target === event.currentTarget &&
          !escapedRef.current &&
          event.target.matches(":focus-visible")
        )
          setOpen(true);
        escapedRef.current = false;
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.key !== "Escape") return;
        close();
        // Return focus to the trigger without reopening the panel.
        escapedRef.current = event.target !== event.currentTarget;
        event.currentTarget.focus();
      },
    },
  };
}
