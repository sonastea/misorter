import { useEffect, useRef, useState } from "react";

export function useDelayedDisclosure(mouseDelay: number) {
  const [open, setOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const longPressRef = useRef(false);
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
    handlers: {
      onMouseEnter: () => {
        clear();
        timerRef.current = setTimeout(() => setOpen(true), mouseDelay);
      },
      onMouseLeave: close,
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
    },
  };
}
