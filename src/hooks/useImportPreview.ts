import { useEffect, useRef, useState } from "react";
import {
  type AdapterOptions,
  type AdapterResult,
  ParserUnavailableError,
} from "@/utils/list-transfer/adapters";
import {
  parseListOffMainThread,
  preloadCsvParser,
} from "@/utils/list-transfer/parse-client";
import {
  loadSortProgress,
  sortProgressKey,
  type SortProgress,
} from "@/utils/sort-progress";
import {
  type ListDraft,
  type DraftResult,
  type ImportIssue,
  LIST_TRANSFER_LIMITS,
} from "@/utils/list-transfer/schema";

const repairableCodes = new Set([
  "blank",
  "nul",
  "title_length",
  "item_length",
  "canonical_size",
  "min_length",
  "max_length",
]);

/** Typing waits for a pause; paste, drop, files and options don't. */
const TYPING_DELAY = 300;
type Source = string | File;

type ParseOptions = Required<
  Pick<AdapterOptions, "format" | "header" | "removeMarkers">
> &
  Pick<AdapterOptions, "itemColumn" | "titleColumn">;

function progressFor(result: AdapterResult) {
  if (!result.success || !result.progress) return;
  const { progress, draft } = result;
  const local = loadSortProgress(
    sortProgressKey(draft.items.map(({ value }) => value))
  );
  const history = ({ decisions, redo }: SortProgress) =>
    JSON.stringify([decisions, redo]);
  return {
    progress,
    items: draft.items,
    local: local && history(local) !== history(progress) ? local : null,
  };
}

// A failed read can change the CSV mapping and errors while the last
// readable draft stays visible. Only a ready preview can be edited.
type ReadState = {
  status: "empty" | "ready" | "failed" | "reader-failed";
  mapping?: AdapterResult;
  issues: ImportIssue[];
  preview?: ListDraft;
  validation?: DraftResult;
  records: number[];
  fileProgress?: ReturnType<typeof progressFor>;
};
const emptyRead: ReadState = { status: "empty", issues: [], records: [] };

export function useImportPreview() {
  const [source, setSource] = useState<Source>("");
  const [read, setRead] = useState<ReadState>(emptyRead);
  const [pending, setPending] = useState(false);
  const [page, setPage] = useState(0);
  const [options, setOptions] = useState<ParseOptions>({
    format: "auto",
    header: true,
    removeMarkers: false,
  });
  const revisionRef = useRef(0);
  const timerRef = useRef<number>(undefined);

  // Cancel the debounce and ignore any file or worker response already in flight.
  const invalidate = () => {
    revisionRef.current++;
    window.clearTimeout(timerRef.current);
  };
  useEffect(() => invalidate, []);
  useEffect(preloadCsvParser, []);

  const parse = async (
    request: number,
    from: Source,
    parseOptions: ParseOptions
  ) => {
    const fail = (code: string, message: string) =>
      setRead((last) => ({
        ...last,
        status: "failed",
        issues: [{ severity: "error", code, message }],
      }));
    try {
      if (
        typeof from !== "string" &&
        from.size > LIST_TRANSFER_LIMITS.maxBytes
      ) {
        return fail(
          "input_size",
          "Choose a file at most 1 MiB (1,048,576 bytes)."
        );
      }
      const input =
        typeof from === "string"
          ? from
          : new Uint8Array(await from.arrayBuffer());
      if (request !== revisionRef.current) return;
      const result = await parseListOffMainThread(input, {
        ...parseOptions,
        filename: typeof from === "string" ? undefined : from.name,
      });
      if (request !== revisionRef.current) return;
      const { draft } = result;
      const issues = result.issues.filter(
        (issue) =>
          issue.code !== "duplicates" &&
          (!draft || !repairableCodes.has(issue.code))
      );
      if (!draft) {
        setRead((last) => ({
          ...last,
          status: "failed",
          mapping: result,
          issues,
        }));
        return;
      }
      setRead({
        status: "ready",
        mapping: result,
        issues,
        preview: draft,
        validation: result.validation,
        records: result.records ?? draft.items.map((_, index) => index),
        fileProgress: progressFor(result),
      });
      setPage(0);
    } catch (cause) {
      if (request !== revisionRef.current) return;
      if (cause instanceof ParserUnavailableError) {
        setRead((last) => ({ ...last, status: "reader-failed", issues: [] }));
      } else {
        fail(
          "file_read",
          "Could not read this file. Choose it again or paste its contents."
        );
      }
    } finally {
      if (request === revisionRef.current) setPending(false);
    }
  };

  /** Re-previews `from`; any earlier parse, waiting or running, is dropped. */
  const run = (from: Source, next: ParseOptions, delay = 0) => {
    invalidate();
    setSource(from);
    setOptions(next);
    setPending(from !== "");
    if (from === "") return setRead(emptyRead);
    const request = revisionRef.current;
    timerRef.current = window.setTimeout(
      () => void parse(request, from, next),
      delay
    );
  };

  const previewCurrent = read.status === "ready" && !pending;
  const editPreview = (preview: ListDraft, records = read.records) => {
    if (!previewCurrent) return;
    // Only the untouched draft can reuse validation from the worker.
    setRead({
      ...read,
      preview,
      records,
      validation: undefined,
      issues:
        preview.title === read.preview?.title
          ? read.issues
          : read.issues.filter((issue) => issue.code !== "csv_titles"),
    });
  };

  return {
    ...read,
    source,
    options,
    pending,
    previewCurrent,
    page,
    setPage,
    editPreview,
    invalidate,
    retry: () => run(source, options),
    setOption: (change: Partial<ParseOptions>) =>
      run(source, { ...options, ...change }),
    // A new source starts with columns picked from its own headers.
    changeSource: (next: Source, typed: boolean) =>
      run(
        next,
        { ...options, itemColumn: undefined, titleColumn: undefined },
        typed ? TYPING_DELAY : 0
      ),
  };
}
