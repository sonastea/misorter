import { useEffect, useState, useSyncExternalStore } from "react";
import {
  getNotifyState,
  subscribeNotify,
  toasterMounted,
} from "@/utils/notify";

/** Runs after the toaster's own effects, once it is listening for toasts. */
function MountedSignal() {
  useEffect(() => toasterMounted(), []);
  return null;
}

/**
 * Mounts Sonner's toaster once the first message has loaded it, and shows
 * a plain announced fallback when it couldn't be loaded.
 */
export default function Notifications() {
  const { requested, toaster, fallback } = useSyncExternalStore(
    subscribeNotify,
    getNotifyState
  );
  const [hidden, setHidden] = useState<number>();
  useEffect(() => {
    if (!fallback) return;
    const timer = window.setTimeout(() => setHidden(fallback.id), 4000);
    return () => window.clearTimeout(timer);
  }, [fallback]);

  if (toaster) {
    const Toaster = toaster.default;
    return (
      <>
        <Toaster />
        <MountedSignal />
      </>
    );
  }
  if (!requested) return null;
  const visible = fallback && fallback.id !== hidden;
  return (
    <div className="notifyFallback" role="status">
      {visible && (
        <p
          className="notifyFallback-message"
          data-kind={fallback.kind}
          // Errors are announced at once, like an alert toast.
          role={fallback.kind === "error" ? "alert" : undefined}
        >
          {fallback.text}
        </p>
      )}
    </div>
  );
}
