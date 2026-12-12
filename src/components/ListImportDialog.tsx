import { Icon, closePath } from "@/components/Icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/fields";
import {
  Description,
  DialogTitle,
  Field,
  Input,
  Label,
  Radio,
  RadioGroup,
  Textarea,
} from "@headlessui/react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import ListPager from "@/components/ListPager";
import { withContentKeys } from "@/utils/react-keys";
import { useImportPreview } from "@/hooks/useImportPreview";
import type {
  ImportFormat,
  TransferFormat,
} from "@/utils/list-transfer/adapters";
import type { SortProgress } from "@/utils/sort-progress";
import {
  type ListDraft,
  utf8ByteLength,
  validateDraft,
} from "@/utils/list-transfer/schema";
import { combineDrafts, type ImportMode } from "@/utils/list-transfer/draft";
import "@/styles/import.css";

const describe = (progress: SortProgress) =>
  progress.finished
    ? "finished"
    : `Battle #${progress.battle} · ${progress.percent}% sorted`;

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

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;
const fileSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : `${Math.ceil(bytes / 1024)} KB`;
const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.userAgent);

/** Fields where a paste edits the field instead of replacing the source. */
const isTextEntry = (target: EventTarget) =>
  target instanceof HTMLElement &&
  (!!target.closest("textarea, select, [contenteditable]") ||
    (target instanceof HTMLInputElement &&
      !["file", "checkbox", "radio", "button"].includes(target.type)));

const icons = {
  file: (
    <Icon path="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4" />
  ),
  text: <Icon path="M4 6h16M4 10h16M4 14h10M4 18h7" />,
  close: <Icon path={closePath} />,
  drop: <Icon path="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19h14" />,
};

function ColumnSelect({
  label,
  columns,
  value,
  onChange,
}: {
  label: "Item column" | "Title column";
  columns: string[];
  value: number | null | undefined;
  onChange: (column: number | undefined) => void;
}) {
  return (
    <Field className="import-select">
      <Label>{label}</Label>
      <NativeSelect
        value={value ?? ""}
        onChange={({ target }) =>
          onChange(target.value === "" ? undefined : Number(target.value))
        }
      >
        <option value="">
          {label === "Item column" ? "Choose a column" : "None"}
        </option>
        {columns.map((column, index) => (
          <option key={column} value={index}>
            {column}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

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
  const reader = useImportPreview();
  const {
    source,
    options,
    pending,
    previewCurrent,
    mapping,
    issues,
    preview,
    validation,
    records,
    fileProgress,
    page,
    editPreview,
    setOption,
  } = reader;
  const file = typeof source === "string" ? undefined : source;
  const text = typeof source === "string" ? source : "";
  const [pasted, setPasted] = useState(false);
  // The text box stays open while someone types; paste, drop and files
  // fold it into the source chip.
  const [editingText, setEditingText] = useState(true);
  const [dragging, setDragging] = useState(false);
  const parsedFormat = mapping?.format ?? "text";
  const [mode, setMode] = useState<ImportMode>("replace");
  const [keepLocal, setKeepLocal] = useState(false);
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
  const takeSource = (next: string | File, typed = false) => {
    // Typing into an empty box is the person's own text; a paste stays one.
    if (typeof next === "string") {
      setPasted(typed ? pasted && text !== "" : next !== "");
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
    setEditingText(typed || next === "");
    reader.changeSource(next, typed);
  };
  const clearSource = () => {
    takeSource("");
    requestAnimationFrame(() => sourceRef.current?.focus());
  };
  const close = () => {
    reader.invalidate();
    onClose();
  };

  const notices = issues.filter((issue) => issue.severity === "info");
  // Structural native errors cannot be repaired by editing a stripped candidate.
  const structuralIssues = issues.filter(
    (issue) =>
      issue.severity === "error" &&
      !(mode === "append" && issue.code === "csv_titles")
  );
  const imported = useMemo(
    () => validation ?? (preview && validateDraft(preview)),
    [preview, validation]
  );
  const combined = useMemo(
    () =>
      mode === "append" && preview
        ? combineDrafts(current, preview, mode)
        : imported,
    [current, preview, mode, imported]
  );
  // Index once instead of scanning all validation issues for each visible row.
  const { rowErrors, listErrors, titleIssue } = useMemo(() => {
    const rows = new Map<number, string[]>();
    const listErrors = [];
    let titleIssue;
    for (const issue of imported?.issues ?? []) {
      const [field, index] = issue.path ?? [];
      if (field === "title") titleIssue ??= issue;
      else if (field === "items" && typeof index === "number") {
        const messages = rows.get(index);
        if (messages) messages.push(issue.message);
        else rows.set(index, [issue.message]);
      } else listErrors.push(issue);
    }
    return { rowErrors: rows, listErrors, titleIssue };
  }, [imported]);
  // Append errors refer to the combined list, not the preview's row numbers.
  const errors = structuralIssues.concat(
    mode === "append" ? (combined?.issues ?? []) : listErrors
  );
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
  const removeRow = (index: number, button: HTMLElement) => {
    if (!preview) return;
    // A neighbouring row on this page takes focus before this one goes.
    const row = button.closest("li");
    const neighbour = (
      row?.nextElementSibling ?? row?.previousElementSibling
    )?.querySelector<HTMLElement>(".import-itemRemove");
    if (neighbour) neighbour.focus();
    else afterRenderRef.current = "removed";
    editPreview(
      {
        ...preview,
        items: preview.items.filter((_, i) => i !== index),
      },
      records.filter((_, i) => i !== index)
    );
    reader.setPage(
      Math.min(
        page,
        Math.max(0, Math.ceil((preview.items.length - 1) / PAGE) - 1)
      )
    );
  };

  const hasSource = source !== "";
  const start = page * PAGE;
  const sourceLabel = (index: number) =>
    parsedFormat === "json"
      ? `source items[${records[index]}]`
      : parsedFormat === "csv"
        ? `source record ${records[index]}`
        : `source line ${records[index]}`;
  const csvTitles = issues.some((issue) => issue.code === "csv_titles");
  const count = preview?.items.length ?? 0;
  const applyLabel = preview
    ? `${mode === "append" ? "Add" : "Import"} ${plural(count, "item")}`
    : "Import";

  return (
    <Dialog open onClose={close} className="transfer-dialog">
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
          if (dropped) takeSource(dropped);
        }}
      >
        <DialogContent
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
            takeSource(text);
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
                    if (picked) takeSource(picked);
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
                            fileSize(file ? file.size : utf8ByteLength(text)),
                            preview && formatNames[parsedFormat],
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                    </span>
                  </span>
                  {file ? (
                    <Button
                      variant="ghost"
                      className="import-quiet"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Replace file
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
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
                    variant="ghost"
                    size="icon"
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
                hidden={!editingText}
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
                  value={text}
                  onChange={(event) => takeSource(event.target.value, true)}
                />
                {preview && (
                  <div className="import-zoneBar import-zoneJump">
                    <Button
                      variant="ghost"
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
                      variant="outline"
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
                          <ColumnSelect
                            label="Item column"
                            columns={mapping.columns}
                            value={options.itemColumn ?? mapping.itemColumn}
                            onChange={(itemColumn) => setOption({ itemColumn })}
                          />
                          <ColumnSelect
                            label="Title column"
                            columns={mapping.columns}
                            value={
                              options.titleColumn === undefined
                                ? mapping.titleColumn
                                : options.titleColumn
                            }
                            onChange={(column) =>
                              setOption({ titleColumn: column ?? null })
                            }
                          />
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

            {reader.status === "reader-failed" && !pending && (
              <div className="import-alert" role="alert">
                <p>
                  Couldn&rsquo;t load the CSV reader. Check your connection and
                  try again.
                </p>
                <Button
                  variant="outline"
                  className="transfer-button import-retry"
                  onClick={reader.retry}
                >
                  Try again
                </Button>
              </div>
            )}

            {errors.length > 0 && (
              <div className="import-alert" role="alert">
                <p>
                  {reader.status === "ready"
                    ? "Fix these before importing:"
                    : "This couldn't be read as a list:"}
                </p>
                <ul>
                  {withContentKeys(errors, JSON.stringify).map(
                    ({ key, item: issue }) => (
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
                    )
                  )}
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
                      onChange={(event) =>
                        editPreview({ ...preview, title: event.target.value })
                      }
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
                    <NativeSelect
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
                    </NativeSelect>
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
                    {rowErrors.size > 0 && (
                      <span className="import-ruleFix">
                        {` · ${rowErrors.size.toLocaleString()} to fix`}
                      </span>
                    )}
                  </span>
                </p>
                {/* The status region stays mounted, so new notes are announced. */}
                <div role="status">
                  {notices.length > 0 && (
                    <ul className="import-notices">
                      {withContentKeys(notices, JSON.stringify).map(
                        ({ key, item: issue }) => (
                          <li key={key}>{issue.message}</li>
                        )
                      )}
                    </ul>
                  )}
                </div>

                <ol ref={itemsRef} className="import-items" start={start + 1}>
                  {preview.items
                    .slice(start, start + PAGE)
                    .map((item, offset) => {
                      const index = start + offset;
                      const rowIssues = rowErrors.get(index);
                      return (
                        <Field
                          as="li"
                          key={records[index]}
                          className="import-item"
                          disabled={!previewCurrent}
                          data-invalid={rowIssues ? true : undefined}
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
                            aria-invalid={!!rowIssues}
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
                            variant="ghost"
                            size="icon"
                            className="import-iconButton import-itemRemove"
                            aria-label={`Remove item ${index + 1}`}
                            disabled={!previewCurrent}
                            onClick={(event) =>
                              removeRow(index, event.currentTarget)
                            }
                          >
                            {icons.close}
                          </Button>
                          {rowIssues && (
                            <Description className="import-itemError">
                              {rowIssues.join(" ")}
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
                    reader.setPage(next);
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
            <Button variant="ghost" className="transfer-button" onClick={close}>
              Cancel
            </Button>
            <Button
              className="transfer-button transfer-primary"
              disabled={!canApply}
              onClick={() => {
                if (!canApply || !preview || !combined?.draft) return;
                reader.invalidate();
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
        </DialogContent>
      </div>
    </Dialog>
  );
}
