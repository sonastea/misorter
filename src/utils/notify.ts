/**
 * Toast notifications without loading Sonner up front. The first message
 * loads the toaster; messages sent meanwhile are queued and shown once it
 * has mounted. If it can't load (for example offline), a small built-in
 * fallback shows and announces the message instead, and the next message
 * tries loading again.
 */
import toasterUrl from "virtual:feature-urls/Toaster";
import { retryable } from "@/utils/retry-import";

// Its own URL module: the shared one changes with every feature chunk.
const loadToaster = retryable(() => import("@/components/Toaster"), toasterUrl);

export type NotifyKind = "success" | "error" | "warning";
type Message = { kind: NotifyKind; text: string };
type ToasterModule = Awaited<ReturnType<typeof loadToaster>>;

export type NotifyState = {
  /**
   * A message was requested: the fallback's live region mounts now, empty,
   * so a fallback message inserted later is announced.
   */
  requested?: boolean;
  /** The toaster, once loaded; Notifications mounts it. */
  toaster?: ToasterModule;
  /** Shown while the toaster can't be loaded. */
  fallback?: Message & { id: number };
};

let state: NotifyState = {};
let mounted = false;
let loading = false;
let fallbackId = 0;
const queue: Message[] = [];
const listeners = new Set<() => void>();

function setState(next: NotifyState) {
  state = next;
  listeners.forEach((listener) => listener());
}

export const subscribeNotify = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getNotifyState = () => state;

function show({ kind, text }: Message) {
  state.toaster?.toast[kind](text);
}

/** Called by Notifications once Sonner's Toaster is listening. */
export function toasterMounted() {
  mounted = true;
  queue.splice(0).forEach(show);
  if (state.fallback) setState({ requested: true, toaster: state.toaster });
}

function notify(kind: NotifyKind, text: string) {
  if (mounted) {
    show({ kind, text });
    return;
  }
  queue.push({ kind, text });
  if (loading || state.toaster) return;
  loading = true;
  if (!state.requested) setState({ ...state, requested: true });
  loadToaster().then(
    (toaster) => {
      loading = false;
      setState({ requested: true, toaster });
    },
    () => {
      loading = false;
      // Keep the queue short: only the latest message is still relevant.
      const latest = queue.splice(0).pop();
      if (latest) {
        setState({
          requested: true,
          fallback: { ...latest, id: ++fallbackId },
        });
      }
    }
  );
}

export const toast = {
  success: (text: string) => notify("success", text),
  error: (text: string) => notify("error", text),
  warning: (text: string) => notify("warning", text),
};
