import { useEffect, useRef, useState } from "react";

/** A request belongs to this mounted owner and can be canceled without aborting shared code loading. */
export function useFeatureRequest<T>(load: () => Promise<T>) {
  const [module, setModule] = useState<T>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const revisionRef = useRef(0);
  const busyRef = useRef(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  useEffect(
    () => () => {
      revisionRef.current++;
      busyRef.current = false;
    },
    []
  );
  const cancel = () => {
    revisionRef.current++;
    busyRef.current = false;
    setLoading(false);
    setError(false);
    triggerRef.current?.focus();
  };
  const request = async (ready: (module: T) => void) => {
    if (busyRef.current) return;
    if (!error && document.activeElement instanceof HTMLElement) {
      triggerRef.current = document.activeElement;
    }
    busyRef.current = true;
    const id = ++revisionRef.current;
    setLoading(true);
    setError(false);
    try {
      const result = await load();
      if (id !== revisionRef.current) return;
      setModule(() => result);
      // Headless UI records this control as the dialog's restoration target,
      // even if the user moved focus while the module was downloading.
      triggerRef.current?.focus();
      ready(result);
    } catch {
      if (id === revisionRef.current) setError(true);
    } finally {
      if (id === revisionRef.current) {
        busyRef.current = false;
        setLoading(false);
      }
    }
  };
  return { module, loading, error, request, cancel };
}
