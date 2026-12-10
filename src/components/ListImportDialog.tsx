import {
  Button,
  Description,
  Dialog,
  DialogPanel,
  DialogTitle,
  Field,
  Input,
  Label,
  Radio,
  RadioGroup,
  Select,
  Textarea,
} from "@headlessui/react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ListPager from "@/components/ListPager";
import { withContentKeys } from "@/utils/react-keys";
import {
  type AdapterOptions,
  type ImportFormat,
  type TransferFormat,
  type AdapterResult,
  ParserUnavailableError,
} from "@/utils/list-transfer/adapters";
import {
  parseListOffMainThread,
  preloadCsvParser,
} from "@/utils/list-transfer/parse-client";
import { combineDrafts, type ImportMode } from "@/utils/list-transfer/draft";
import {
  loadSortProgress,
  sortProgressKey,
  type SortProgress,
} from "@/utils/sort-progress";
import {
  type DraftResult,
  type ImportIssue,
  type ListDraft,
  LIST_TRANSFER_LIMITS,
  utf8ByteLength,
  validateDraft,
} from "@/utils/list-transfer/schema";
import "@/styles/import.css";

const describe = (progress: SortProgress) =>
  progress.finished
    ? "finished"
    : `Battle #${progress.battle} · ${progress.percent}% sorted`;

const repairableCodes = new Set([
  "blank",
  "nul",
  "title_length",
  "item_length",
  "canonical_size",
  "min_length",
  "max_length",
]);

const formatNames: Record<TransferFormat, string> = {
  text: "Plain text",
  csv: "CSV",
  json: "JSON",
};
const formatChoices: { value: ImportFormat; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "text", label: "Text" },
  { value: "csv", label: "CSV" },
  { value: "json", label: "JSON" },
];
const PAGE = 50;
/** Typing waits for a pause; paste, drop, files and options don't. */
const TYPING_DELAY = 300;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;
const fileSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : `${Math.ceil(bytes / 1024)} KB`;
const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.userAgent);

type Source = { text: string } | { file: File };

/** Fields where a paste edits the field instead of replacing the source. */
const isTextEntry = (target: EventTarget) =>
  target instanceof HTMLElement &&
  (!!target.closest("textarea, select, [contenteditable]") ||
    (target instanceof HTMLInputElement &&
      !["file", "checkbox", "radio", "button"].includes(target.type)));
type ParseOptions = Required<
  Pick<AdapterOptions, "format" | "header" | "removeMarkers">
> &
  Pick<AdapterOptions, "itemColumn" | "titleColumn">;

const icon = (path: string) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d={path} />
  </svg>
);
const icons = {
  paste: icon(
    "M9 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM9 12h6M9 16h4"
  ),
  file: icon(
    "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4"
  ),
  text: icon("M4 6h16M4 10h16M4 14h10M4 18h7"),
  close: icon("M6 6l12 12M18 6 6 18"),
  drop: icon("M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19h14"),
};

export default function ListImportDialog({
  current,
  onApply,
  onClose,
}: {
  current: ListDraft;
  /**
   * `progress` is passed only when it still fits the applied items.
   * `combined` is the whole resulting draft, already validated.
   */
  onApply: (
    draft: ListDraft,
    mode: ImportMode,
    progress: SortProgress | undefined,
    combined: ListDraft
  ) => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState("");
  const [file, setFile] = useState<File>();
  const [pasted, setPasted] = useState(false);
  // The text box stays open while someone types; paste, drop and files
  // fold it into the source chip.
  const [editingText, setEditingText] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<ListDraft>();
  // Validation computed with the parse (in the worker for large CSV),
  // reused while the preview is still exactly that draft.
  const [parsed, setParsed] = useState<{
    draft: ListDraft;
    validation: DraftResult;
  }>();
  // The last good preview stays on screen when a re-read fails, but it no
  // longer matches the source, so it can't be imported.
  const [stale, setStale] = useState(false);
  // The CSV reader itself didn't load: the connection, not the file.
  const [readerFailed, setReaderFailed] = useState(false);
  const [records, setRecords] = useState<number[]>([]);
  const [issues, setIssues] = useState<ImportIssue[]>([]);
  const [mode, setMode] = useState<ImportMode>("replace");
  const [pending, setPending] = useState(false);
  const [page, setPage] = useState(0);
  const [options, setOptions] = useState<ParseOptions>({
    format: "auto",
    header: true,
    removeMarkers: false,
  });
  const [parsedFormat, setParsedFormat] = useState<TransferFormat>("text");
  const [mapping, setMapping] = useState<AdapterResult>();
  // Sort progress from a version 2 file, and the items it was recorded on.
  // Item edits replace the items array; title edits keep it.
  const [fileProgress, setFileProgress] = useState<{
    progress: SortProgress;
    items: ListDraft["items"];
    /** Progress this device already has for the same items, if different. */
    local: SortProgress | null;
  }>();
  const [keepLocal, setKeepLocal] = useState(false);
  const revisionRef = useRef(0);
  // Each source or option change is a new version; the preview belongs to
  // the version that produced it, and is editable and importable only while
  // that is still the current one.
  const sourceVersionRef = useRef(0);
  const [sourceVersion, setSourceVersion] = useState(0);
  const [previewVersion, setPreviewVersion] = useState(0);
  const timerRef = useRef<number>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const itemsRef = useRef<HTMLOListElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const previewHeadingRef = useRef<HTMLHeadingElement>(null);
  const previewHeadingId = useId();
  // After paging, the first new row comes into view; after removing the
  // only row on a page, focus moves to the page before it.
  const afterRenderRef = useRef<"paged" | "removed" | null>(null);
  useLayoutEffect(() => {
    const action = afterRenderRef.current;
    if (!action) return;
    afterRenderRef.current = null;
    const rows = itemsRef.current?.children;
    if (action === "paged") {
      rows?.[0]?.scrollIntoView({ block: "nearest" });
      return;
    }
    const buttons =
      itemsRef.current?.querySelectorAll<HTMLElement>(".import-itemRemove");
    (buttons?.[buttons.length - 1] ?? titleRef.current)?.focus();
  });
  useEffect(
    () => () => {
      revisionRef.current++;
      window.clearTimeout(timerRef.current);
    },
    []
  );
  useEffect(preloadCsvParser, []);

  /** Drops any parse still waiting or running, e.g. after a preview edit. */
  const invalidate = () => {
    revisionRef.current++;
    window.clearTimeout(timerRef.current);
    setPending(false);
  };

  const parse = async (
    request: number,
    version: number,
    from: Source,
    parseOptions: ParseOptions
  ) => {
    try {
      if ("file" in from && from.file.size > LIST_TRANSFER_LIMITS.maxBytes) {
        setIssues([
          {
            severity: "error",
            code: "input_size",
            message: "Choose a file at most 1 MiB (1,048,576 bytes).",
          },
        ]);
        setStale(true);
        return;
      }
      const input =
        "file" in from
          ? new Uint8Array(await from.file.arrayBuffer())
          : from.text;
      if (request !== revisionRef.current) return;
      const { result, validation } = await parseListOffMainThread(input, {
        ...parseOptions,
        filename: "file" in from ? from.file.name : undefined,
      });
      if (request !== revisionRef.current) return;
      setMapping(result);
      setIssues(
        result.issues.filter(
          (issue) =>
            issue.code !== "duplicates" &&
            (!result.draft || !repairableCodes.has(issue.code))
        )
      );
      setParsedFormat(result.format);
      if (!result.draft) {
        setStale(true);
        return;
      }
      setStale(false);
      const progress = result.success ? result.progress : undefined;
      const items = result.draft.items;
      const local =
        progress &&
        loadSortProgress(sortProgressKey(items.map(({ value }) => value)));
      setFileProgress(
        progress && {
          progress,
          items,
          local:
            local &&
            JSON.stringify([local.decisions, local.redo]) !==
              JSON.stringify([progress.decisions, progress.redo])
              ? local
              : null,
        }
      );
      setPreview(result.draft);
      setPreviewVersion(version);
      setParsed(validation && { draft: result.draft, validation });
      setRecords(result.records || items.map((_, index) => index));
      setPage(0);
    } catch (cause) {
      if (request !== revisionRef.current) return;
      if (cause instanceof ParserUnavailableError) {
        setIssues([]);
        setReaderFailed(true);
        setStale(true);
        return;
      }
      setIssues([
        {
          severity: "error",
          code: "file_read",
          message:
            "Could not read this file. Choose it again or paste its contents.",
        },
      ]);
      setStale(true);
    } finally {
      if (request === revisionRef.current) setPending(false);
    }
  };

  /** Re-previews `from`; any earlier parse, waiting or running, is dropped. */
  const run = (from: Source | null, next: ParseOptions, delay = 0) => {
    invalidate();
    setReaderFailed(false);
    const request = revisionRef.current;
    const version = ++sourceVersionRef.current;
    setSourceVersion(version);
    if (!from || ("text" in from && from.text === "")) {
      setPreview(undefined);
      setStale(false);
      setIssues([]);
      setMapping(undefined);
      setFileProgress(undefined);
      return;
    }
    setPending(true);
    timerRef.current = window.setTimeout(
      () => void parse(request, version, from, next),
      delay
    );
  };
  const currentSource: Source | null = file ? { file } : { text: source };
  // A new source starts with columns picked from its own headers.
  const freshOptions = {
    ...options,
    itemColumn: undefined,
    titleColumn: undefined,
  };
  const setOption = (change: Partial<ParseOptions>) => {
    const next = { ...options, ...change };
    setOptions(next);
    run(currentSource, next);
  };
  const takeText = (text: string, typed: boolean) => {
    // Typing into an empty box is the person's own text; a paste stays one.
    setPasted(typed ? pasted && source !== "" : true);
    setSource(text);
    setFile(undefined);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setOptions(freshOptions);
    // Folding the box away moves focus to the chip (the focus trap).
    if (!typed) setEditingText(false);
    run({ text }, freshOptions, typed ? TYPING_DELAY : 0);
  };
  const takeFile = (picked: File) => {
    setFile(picked);
    setSource("");
    setEditingText(false);
    setOptions(freshOptions);
    run({ file: picked }, freshOptions);
  };
  const clearSource = () => {
    setSource("");
    setFile(undefined);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setEditingText(true);
    run(null, freshOptions);
    requestAnimationFrame(() => sourceRef.current?.focus());
  };
  const close = () => {
    invalidate();
    onClose();
  };

  // Structural native errors cannot be repaired by editing a stripped candidate.
  const structuralIssues = issues.filter(
    (issue) =>
      issue.severity === "error" &&
      !(mode === "append" && issue.code === "csv_titles")
  );
  const imported = useMemo(
    () =>
      preview &&
      (parsed?.draft === preview ? parsed.validation : validateDraft(preview)),
    [preview, parsed]
  );
  const combined = useMemo(() => {
    if (!preview) return undefined;
    // Successful strict validation guarantees the same canonical title/value shape.
    if (mode === "replace" && imported?.success) return imported;
    return combineDrafts(current, preview, mode);
  }, [current, preview, mode, imported]);
  const rowsToFix = new Set(
    imported?.issues
      .filter((issue) => issue.path?.[0] === "items" && issue.path.length > 2)
      .map((issue) => issue.path?.[1])
  );
  // Row problems show on their rows; everything else is listed up top.
  const errors = [
    ...structuralIssues,
    ...(combined?.issues.filter(
      (issue) =>
        !(
          mode === "replace" &&
          issue.path?.[0] === "items" &&
          rowsToFix.has(issue.path[1])
        ) && !(mode === "replace" && issue.path?.[0] === "title")
    ) || []),
  ];
  // Not yet replaced by (or failed to be replaced by) a newer source.
  const previewCurrent =
    !!preview && previewVersion === sourceVersion && !pending && !stale;
  const canApply =
    previewCurrent && !!combined?.success && !structuralIssues.length;
  const previewItems = preview?.items;
  // Decisions refer to item positions: any item edit or append drops them.
  const progressFits =
    !!fileProgress && mode === "replace" && previewItems === fileProgress.items;
  // Later copies of a value; the first one is the original.
  const duplicateRows = useMemo(() => {
    const seen = new Set<string>();
    const rows = new Set<number>();
    previewItems?.forEach(({ value }, index) => {
      if (seen.has(value)) rows.add(index);
      seen.add(value);
    });
    return rows;
  }, [previewItems]);
  const editPreview = (next: ListDraft) => {
    invalidate();
    setPreview(next);
  };
  const removeRow = (index: number, button: HTMLElement) => {
    if (!preview) return;
    // A neighbouring row on this page takes focus before this one goes.
    const row = button.closest("li");
    const neighbour = (
      row?.nextElementSibling ?? row?.previousElementSibling
    )?.querySelector<HTMLElement>(".import-itemRemove");
    if (neighbour) neighbour.focus();
    else afterRenderRef.current = "removed";
    editPreview({
      ...preview,
      items: preview.items.filter((_, i) => i !== index),
    });
    setRecords(records.filter((_, i) => i !== index));
    setPage(
      Math.min(
        page,
        Math.max(0, Math.ceil((preview.items.length - 1) / PAGE) - 1)
      )
    );
  };

  const hasSource = !!file || source !== "";
  const showText = !file && (editingText || !hasSource);
  const start = page * PAGE;
  const sourceLabel = (index: number) =>
    parsedFormat === "json"
      ? `source items[${records[index]}]`
      : parsedFormat === "csv"
        ? `source record ${records[index]}`
        : `source line ${records[index]}`;
  const titleIssue = imported?.issues.find(
    (issue) => issue.path?.[0] === "title"
  );
  const csvTitles = issues.some((issue) => issue.code === "csv_titles");
  const count = preview?.items.length ?? 0;
  const applyLabel = !preview
    ? "Import"
    : mode === "append"
      ? `Add ${plural(count, "item")}`
      : `Import ${plural(count, "item")}`;

  return (
    <Dialog open onClose={close} className="transfer-dialog">
      <div className="transfer-backdrop" aria-hidden="true" />
      <div
        className="transfer-position import-position"
        // Never let a file dropped beside the panel open in the tab.
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node))
            setDragging(false);
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDragging(false);
          const dropped = event.dataTransfer.files[0];
          if (dropped) takeFile(dropped);
        }}
      >
        <DialogPanel
          className="transfer-panel import-panel"
          data-dragging={dragging || undefined}
          onPaste={(event) => {
            // Ctrl/Cmd+V, the context menu and Edit > Paste all land here.
            const text = event.clipboardData.getData("text/plain");
            const box = sourceRef.current;
            const target = event.target;
            if (!text) return;
            if (target === box) {
              // Adding to text already in the box keeps the normal paste.
              if (
                box.value &&
                (box.selectionStart !== 0 ||
                  box.selectionEnd !== box.value.length)
              )
                return;
            } else if (isTextEntry(target)) return;
            event.preventDefault();
            takeText(text, false);
          }}
        >
          <header className="import-header">
            <DialogTitle className="transfer-heading">Import list</DialogTitle>
            <Description className="import-lede">
              Plain text, CSV or Misorter JSON, up to 1,000 items. Read on this
              device.
            </Description>
          </header>

          <div className="import-body">
            <section className="import-source" aria-label="Source">
              <Field className="import-fileField">
                <Label className="import-visuallyHidden">List file</Label>
                <Input
                  ref={fileInputRef}
                  className="import-visuallyHidden"
                  tabIndex={-1}
                  type="file"
                  accept=".json,.csv,.txt,application/json,text/csv,text/plain"
                  onChange={(event) => {
                    const picked = event.target.files?.[0];
                    if (picked) takeFile(picked);
                  }}
                />
              </Field>

              {hasSource && (
                <div key="chip" className="import-chip">
                  <span className="import-chipIcon">
                    {file ? icons.file : icons.text}
                  </span>
                  <span className="import-chipText">
                    <span className="import-chipName" title={file?.name}>
                      {file ? file.name : pasted ? "Pasted text" : "Your text"}
                    </span>
                    <span className="import-chipMeta" role="status">
                      {pending
                        ? "Reading…"
                        : [
                            fileSize(file ? file.size : utf8ByteLength(source)),
                            preview && formatNames[parsedFormat],
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                    </span>
                  </span>
                  {file ? (
                    <Button
                      className="import-quiet"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Replace file
                    </Button>
                  ) : (
                    <Button
                      className="import-quiet"
                      aria-expanded={editingText}
                      onClick={() => {
                        setEditingText(!editingText);
                        if (!editingText)
                          requestAnimationFrame(() =>
                            sourceRef.current?.focus()
                          );
                      }}
                    >
                      {editingText ? "Hide text" : "Edit text"}
                    </Button>
                  )}
                  <Button
                    className="import-iconButton"
                    aria-label="Clear source"
                    onClick={clearSource}
                  >
                    {icons.close}
                  </Button>
                </div>
              )}

              <div
                key="zone"
                className="import-zone"
                data-empty={!hasSource || undefined}
                hidden={!showText}
              >
                <Textarea
                  ref={sourceRef}
                  // Typing and Ctrl/Cmd+V work as soon as the dialog opens.
                  autoFocus
                  aria-label="Paste list"
                  className="import-zoneText"
                  placeholder={
                    hasSource
                      ? undefined
                      : "Paste or type your list, one item per line"
                  }
                  value={source}
                  onChange={(event) => takeText(event.target.value, true)}
                />
                {preview && (
                  <div className="import-zoneBar import-zoneJump">
                    <Button
                      className="transfer-link import-jump"
                      onClick={() => {
                        previewHeadingRef.current?.scrollIntoView({
                          block: "start",
                        });
                        previewHeadingRef.current?.focus({
                          preventScroll: true,
                        });
                      }}
                    >
                      Go to preview
                    </Button>
                  </div>
                )}
                {!hasSource && (
                  <div className="import-zoneBar">
                    <span className="import-zoneHint" data-keys>
                      <kbd className="sort-key">{isMac ? "⌘" : "Ctrl"}</kbd>
                      <kbd className="sort-key">V</kbd>
                      <span>to paste · drop a file · or</span>
                    </span>
                    <span className="import-zoneHint" data-touch>
                      Paste or type above, or
                    </span>
                    <Button
                      className="transfer-button import-choose"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {icons.file}
                      Choose file
                    </Button>
                  </div>
                )}
              </div>

              {!hasSource && (
                <p className="import-example">
                  Not sure about the format?{" "}
                  <a
                    className="transfer-link"
                    href="/examples/twice-this-is-for.misorter.json"
                    download
                  >
                    Download an example file
                  </a>
                </p>
              )}

              {hasSource && (
                <div className="import-options">
                  <RadioGroup
                    className="import-segmented"
                    aria-label="Import format"
                    value={options.format}
                    onChange={(format: ImportFormat) => setOption({ format })}
                  >
                    {formatChoices.map(({ value, label }) => (
                      <Radio
                        key={value}
                        value={value}
                        className="import-segment"
                      >
                        {value === "auto" && preview && !pending
                          ? `Auto · ${formatNames[parsedFormat]}`
                          : label}
                      </Radio>
                    ))}
                  </RadioGroup>
                  {parsedFormat === "csv" && (
                    <>
                      <Field className="import-check">
                        <Input
                          type="checkbox"
                          checked={options.header}
                          onChange={(event) =>
                            setOption({ header: event.target.checked })
                          }
                        />
                        <Label>Use first row as column headers</Label>
                      </Field>
                      {!!mapping?.columns?.length && (
                        <div className="import-columns">
                          <Field className="import-select">
                            <Label>Item column</Label>
                            <Select
                              value={
                                options.itemColumn ?? mapping.itemColumn ?? ""
                              }
                              onChange={(event) =>
                                setOption({
                                  itemColumn:
                                    event.target.value === ""
                                      ? undefined
                                      : Number(event.target.value),
                                })
                              }
                            >
                              <option value="">Choose a column</option>
                              {mapping.columns.map((column, index) => (
                                <option key={column} value={index}>
                                  {column}
                                </option>
                              ))}
                            </Select>
                          </Field>
                          <Field className="import-select">
                            <Label>Title column</Label>
                            <Select
                              value={
                                options.titleColumn === null
                                  ? ""
                                  : (options.titleColumn ??
                                    mapping.titleColumn ??
                                    "")
                              }
                              onChange={(event) =>
                                setOption({
                                  titleColumn:
                                    event.target.value === ""
                                      ? null
                                      : Number(event.target.value),
                                })
                              }
                            >
                              <option value="">None</option>
                              {mapping.columns.map((column, index) => (
                                <option key={column} value={index}>
                                  {column}
                                </option>
                              ))}
                            </Select>
                          </Field>
                        </div>
                      )}
                    </>
                  )}
                  {parsedFormat === "text" && (
                    <Field className="import-check">
                      <Input
                        type="checkbox"
                        checked={options.removeMarkers}
                        onChange={(event) =>
                          setOption({ removeMarkers: event.target.checked })
                        }
                      />
                      <Label>Remove list markers</Label>
                    </Field>
                  )}
                </div>
              )}
            </section>

            {readerFailed && (
              <div className="import-alert" role="alert">
                <p>
                  Couldn&rsquo;t load the CSV reader. Check your connection and
                  try again.
                </p>
                <Button
                  className="transfer-button import-retry"
                  onClick={() => run(currentSource, options)}
                >
                  Try again
                </Button>
              </div>
            )}

            {errors.length > 0 && (
              <div className="import-alert" role="alert">
                <p>
                  {preview && !stale
                    ? "Fix these before importing:"
                    : "This couldn't be read as a list:"}
                </p>
                <ul>
                  {withContentKeys(errors, (issue) =>
                    JSON.stringify(issue)
                  ).map(({ key, item: issue }) => (
                    <li key={key}>
                      {issue.sourceRecord
                        ? `Record ${issue.sourceRecord}: `
                        : issue.sourceLine
                          ? `Line ${issue.sourceLine}: `
                          : issue.path?.length
                            ? `${issue.path.join(".")}: `
                            : ""}
                      {issue.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {preview && (
              <section
                className="import-review"
                aria-labelledby={previewHeadingId}
                data-stale={!previewCurrent || undefined}
              >
                <h3
                  ref={previewHeadingRef}
                  id={previewHeadingId}
                  className="import-previewHeading"
                  tabIndex={-1}
                >
                  Preview
                </h3>
                {!previewCurrent && (
                  <p className="import-note" role="status">
                    {pending
                      ? "Updating the preview…"
                      : "Showing the last list that could be read. Fix the source above to import."}
                  </p>
                )}
                {mode === "replace" ? (
                  <Field
                    className="import-titleField"
                    disabled={!previewCurrent}
                  >
                    <Label>List title</Label>
                    <Input
                      ref={titleRef}
                      className="import-title"
                      value={preview.title}
                      aria-invalid={!!titleIssue}
                      onChange={(event) => {
                        setIssues(
                          issues.filter((issue) => issue.code !== "csv_titles")
                        );
                        editPreview({ ...preview, title: event.target.value });
                      }}
                    />
                    {(titleIssue || csvTitles) && (
                      <Description className="import-fieldNote">
                        {titleIssue
                          ? titleIssue.message
                          : `Titles found: ${mapping?.titles?.join("; ")}. Enter the one you want.`}
                      </Description>
                    )}
                  </Field>
                ) : (
                  <p className="import-note">
                    Items are added after your{" "}
                    {plural(current.items.length, "item")} in “{current.title}”.
                  </p>
                )}

                {fileProgress && !(progressFits && fileProgress.local) && (
                  <p className="import-note" role="status">
                    {progressFits
                      ? `Includes sort progress (${describe(fileProgress.progress)}). After importing, choose ${fileProgress.progress.finished ? "View results" : "Resume"}.`
                      : "Sort progress is kept only when replacing the list with its items unchanged."}
                  </p>
                )}
                {progressFits && fileProgress.local && (
                  <Field className="import-select import-progressChoice">
                    <Label>Sort progress</Label>
                    <Select
                      value={keepLocal ? "local" : "file"}
                      onChange={(event) =>
                        setKeepLocal(event.target.value === "local")
                      }
                    >
                      <option value="file">
                        Use the file's ({describe(fileProgress.progress)})
                      </option>
                      <option value="local">
                        Keep this device's ({describe(fileProgress.local)})
                      </option>
                    </Select>
                    <Description className="import-fieldNote">
                      This device already has different progress for this list.
                      Only the one you choose is kept.
                    </Description>
                  </Field>
                )}

                <p className="import-rule" aria-live="polite">
                  <span>
                    {plural(count, "item")}
                    {duplicateRows.size > 0 &&
                      ` · ${plural(duplicateRows.size, "duplicate")}`}
                    {rowsToFix.size > 0 && (
                      <span className="import-ruleFix">
                        {` · ${rowsToFix.size.toLocaleString()} to fix`}
                      </span>
                    )}
                  </span>
                </p>
                {/* The status region stays mounted, so new notes are announced. */}
                <div role="status">
                  {issues.some((issue) => issue.severity === "info") && (
                    <ul className="import-notices">
                      {withContentKeys(
                        issues.filter((issue) => issue.severity === "info"),
                        (issue) => JSON.stringify(issue)
                      ).map(({ key, item: issue }) => (
                        <li key={key}>{issue.message}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <ol ref={itemsRef} className="import-items" start={start + 1}>
                  {preview.items
                    .slice(start, start + PAGE)
                    .map((item, offset) => {
                      const index = start + offset;
                      const rowIssues =
                        imported?.issues.filter(
                          (issue) =>
                            issue.path?.[0] === "items" &&
                            issue.path[1] === index
                        ) || [];
                      return (
                        <Field
                          as="li"
                          key={records[index]}
                          className="import-item"
                          disabled={!previewCurrent}
                          data-invalid={rowIssues.length > 0 || undefined}
                        >
                          <span className="import-itemNum" aria-hidden="true">
                            {index + 1}
                          </span>
                          <Textarea
                            className="import-itemText transfer-item-editor"
                            aria-label={`Item ${index + 1} (${sourceLabel(index)})`}
                            value={item.value}
                            rows={Math.min(
                              4,
                              Math.max(1, item.value.split(/\r\n?|\n/).length)
                            )}
                            aria-invalid={rowIssues.length > 0}
                            onChange={(event) =>
                              editPreview({
                                ...preview,
                                items: preview.items.map((row, i) =>
                                  i === index
                                    ? { value: event.target.value }
                                    : row
                                ),
                              })
                            }
                          />
                          {duplicateRows.has(index) && (
                            <span className="import-itemTag">Duplicate</span>
                          )}
                          <Button
                            className="import-iconButton import-itemRemove"
                            aria-label={`Remove item ${index + 1}`}
                            disabled={!previewCurrent}
                            onClick={(event) =>
                              removeRow(index, event.currentTarget)
                            }
                          >
                            {icons.close}
                          </Button>
                          {rowIssues.length > 0 && (
                            <Description className="import-itemError">
                              {rowIssues
                                .map((issue) => issue.message)
                                .join(" ")}
                            </Description>
                          )}
                        </Field>
                      );
                    })}
                </ol>
                <ListPager
                  label="items"
                  page={page}
                  pageSize={PAGE}
                  count={count}
                  onPage={(next) => {
                    afterRenderRef.current = "paged";
                    setPage(next);
                  }}
                />
              </section>
            )}
          </div>

          <footer className="import-footer">
            {preview && current.items.length > 0 && (
              <RadioGroup
                className="import-segmented import-mode"
                aria-label="Apply as"
                value={mode}
                onChange={setMode}
              >
                <Radio value="replace" className="import-segment">
                  Replace list
                </Radio>
                <Radio value="append" className="import-segment">
                  Add to list
                </Radio>
              </RadioGroup>
            )}
            <Button className="transfer-button import-cancel" onClick={close}>
              Cancel
            </Button>
            <Button
              className="transfer-button transfer-primary"
              disabled={!canApply}
              onClick={() => {
                if (!canApply || !preview || !combined?.draft) return;
                invalidate();
                onApply(
                  preview,
                  mode,
                  progressFits && !keepLocal
                    ? fileProgress?.progress
                    : undefined,
                  combined.draft
                );
              }}
            >
              {applyLabel}
            </Button>
          </footer>

          <div className="import-dropOverlay" aria-hidden="true">
            {icons.drop}
            <span>Drop to import</span>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
