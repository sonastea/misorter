import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** A request belongs to this mounted owner and can be canceled without aborting shared code loading. */
export function useFeatureRequest<T>(
  load: () => Promise<T>,
  onReady?: (module: T) => void
) {
  const [state, setState] = useState<
    "idle" | "loading" | "error" | { module: T }
  >("idle");
  const pendingRef = useRef<symbol>(undefined);
  const triggerRef = useRef<HTMLElement | null>(null);
  // A delayed download must use the latest committed editor state.
  const readyRef = useRef(onReady);
  useLayoutEffect(() => {
    readyRef.current = onReady;
  }, [onReady]);
  useEffect(
    () => () => {
      pendingRef.current = undefined;
    },
    []
  );
  const close = () => {
    pendingRef.current = undefined;
    setState("idle");
  };
  const onCancel = () => {
    close();
    triggerRef.current?.focus();
  };
  const open = async () => {
    if (pendingRef.current) return;
    if (state !== "error" && document.activeElement instanceof HTMLElement) {
      triggerRef.current = document.activeElement;
    }
    const id = Symbol();
    pendingRef.current = id;
    setState("loading");
    try {
      const module = await load();
      if (id !== pendingRef.current) return;
      setState({ module });
      // Headless UI records this control as the dialog's restoration target,
      // even if the user moved focus while the module was downloading.
      triggerRef.current?.focus();
      readyRef.current?.(module);
    } catch {
      if (id === pendingRef.current) setState("error");
    } finally {
      if (id === pendingRef.current) pendingRef.current = undefined;
    }
  };
  return {
    module: typeof state === "object" ? state.module : undefined,
    loading: state === "loading",
    error: state === "error",
    open,
    close,
    onRetry: open,
    onCancel,
  };
}
