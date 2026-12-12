import workerUrl from "virtual:feature-urls/ParseWorker";
import {
  type AdapterOptions,
  type AdapterResult,
  detectFormat,
  loadCsvParser,
  parseList,
} from "@/utils/list-transfer/adapters";

export type ParseRequest = {
  id: number;
  input: string | Uint8Array;
  options: AdapterOptions;
};
export type ParseResponse =
  { id: number; result: AdapterResult } | { id: number; error: string };

/** CSV at least this large is parsed in a worker. */
export const WORKER_MIN_BYTES = 32 * 1024;

let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<
  number,
  { resolve: (parsed: AdapterResult) => void; reject: (error: Error) => void }
>();

/** The shared worker, or null once it has failed (e.g. offline before it loaded). */
function getWorker() {
  if (worker !== undefined) return worker;
  try {
    const created = new Worker(workerUrl, { type: "module" });
    created.onmessage = ({ data }: MessageEvent<ParseResponse>) => {
      const request = waiting.get(data.id);
      if (!request) return;
      waiting.delete(data.id);
      if ("error" in data) request.reject(new Error(data.error));
      else request.resolve(data.result);
    };
    created.onerror = (event) => {
      event.preventDefault();
      created.terminate();
      worker = null;
      for (const request of waiting.values()) {
        request.reject(new Error("The list parser could not start."));
      }
      waiting.clear();
    };
    worker = created;
  } catch {
    worker = null;
  }
  return worker;
}

function parseInWorker(
  target: Worker,
  input: string | Uint8Array,
  options: AdapterOptions
) {
  const id = ++nextId;
  return new Promise<AdapterResult>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    // Copied, not transferred: the fallback below may still need the input.
    target.postMessage({ id, input, options } satisfies ParseRequest);
  });
}

/**
 * Loads the CSV reader ahead of need, when the browser is idle: once the
 * import dialog is open, a CSV chosen offline still reads.
 */
export function preloadCsvParser() {
  const load = () => void loadCsvParser().catch(() => {});
  if (typeof requestIdleCallback === "function")
    requestIdleCallback(load, { timeout: 1000 });
  else setTimeout(load, 0);
}

/**
 * Large CSV runs in a worker;
 * if the worker can't load or fails, the main thread parses instead, so
 * import keeps working offline once the dialog has loaded (see
 * `preloadCsvParser`). A CSV reader that can't load rejects with
 * `ParserUnavailableError`, never a parse result blaming the file.
 */
export async function parseListOffMainThread(
  input: string | Uint8Array,
  options: AdapterOptions
): Promise<AdapterResult> {
  const size = typeof input === "string" ? input.length : input.byteLength;
  const target =
    detectFormat("", options) === "csv" && size >= WORKER_MIN_BYTES
      ? getWorker()
      : null;
  if (target) {
    try {
      return await parseInWorker(target, input, options);
    } catch {
      // Fall through to the main thread.
    }
  }
  return parseList(input, options);
}
