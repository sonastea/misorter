import {
  KeyboardEvent,
  memo,
  useCallback,
  useEffect,
  useId,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button, Input, Textarea } from "@headlessui/react";
import { loadImport, loadExport, loadSort } from "@/utils/feature-loaders";
import { useFeatureRequest } from "@/hooks/useFeatureRequest";
import FeatureLoadStatus from "@/components/FeatureLoadStatus";
import ListPager from "@/components/ListPager";
import { CreateListSchema, type ListDraft } from "@/utils/list-transfer/schema";
import * as v from "valibot";
import { type ImportMode } from "@/utils/list-transfer/draft";
import type { ListItem } from "@/routes/index";
import {
  hasSortProgress,
  loadSortProgress,
  saveSortProgress,
  sortProgressKey,
  subscribeSortProgress,
} from "@/utils/sort-progress";
import { toast } from "@/utils/notify";

/** Editable rows mounted at once; an imported 1,000-item list pages. */
const EDITOR_PAGE = 50;
/** Longer lists keep their action bar on screen while scrolling. */
const STICKY_MIN_ITEMS = 5;

interface SetupProps {
  onStartSort: (
    module: Awaited<ReturnType<typeof loadSort>>,
    draft: ListDraft,
    resume: boolean
  ) => void;
  /** `combined`: the resulting draft, already validated by the dialog. */
  onImport: (draft: ListDraft, mode: ImportMode, combined: ListDraft) => void;
  title: string;
  list: ListItem[];
  initialListSize: number;
  setList: (x: ListItem[] | ((prev: ListItem[]) => ListItem[])) => void;
  getListOnce: boolean;
  setGetListOnce: (x: boolean) => void;
  getItemDraft: () => string;
  onItemDraftChange: (value: string) => void;
  setEditTitle: (x: boolean) => void;
  /** A draft already checked on import; Start reuses it while unchanged. */
  validatedDraft?: { title: string; list: ListItem[] };
  /** The add-item field, for focus from outside the editor. */
  addItemRef?: RefObject<HTMLInputElement | null>;
}

const AddItemInput = memo(function AddItemInput({
  inputRef,
  getItemDraft,
  onItemDraftChange,
  onAdd,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  getItemDraft: () => string;
  onItemDraftChange: (value: string) => void;
  onAdd: (value: string) => void;
}) {
  const [value, setValue] = useState(getItemDraft);
  const updateDraft = (next: string) => {
    setValue(next);
    onItemDraftChange(next);
  };
  const add = () => {
    onAdd(value);
    updateDraft("");
  };

  return (
    <div className="home-inputContainer">
      <Input
        ref={inputRef}
        aria-label="Add an item to the list"
        className="home-listInput"
        type="text"
        placeholder="Add an item to the list"
        name="newItem"
        value={value}
        onChange={(event) => updateDraft(event.target.value)}
        onKeyDown={(event) => {
          // Confirming an IME candidate must not add the item.
          if (
            event.key === "Enter" &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            event.stopPropagation();
            add();
          }
        }}
      />
      <Button
        aria-label="Add item to the list"
        className="home-inputButton"
        onClick={add}
        type="button"
      >
        <svg className="home-inputButtonIcon" viewBox="0 0 24 24">
          <path
            fill="currentColor"
            d="M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z"
          />
        </svg>
      </Button>
    </div>
  );
});

const ItemRow = memo(function ItemRow({
  item,
  index,
  onChange,
  onRemove,
}: {
  item: ListItem;
  index: number;
  onChange: (id: string, value: string) => void;
  /** `focused`: a neighbouring row already took focus. */
  onRemove: (id: string, focused: boolean) => void;
}) {
  return (
    <li className="home-item">
      <Textarea
        className="transfer-item-editor"
        aria-label={`Edit item ${index + 1}`}
        value={item.value}
        rows={Math.min(6, item.value.split(/\r\n|\r|\n/).length)}
        onChange={(event) => onChange(item.id, event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.code === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      <Button
        type="button"
        className="home-removeItem"
        aria-label={`Remove item ${index + 1}`}
        onClick={(event) => {
          const row = event.currentTarget.closest("li");
          const neighbour = (
            row?.nextElementSibling ?? row?.previousElementSibling
          )?.querySelector<HTMLElement>(".home-removeItem");
          neighbour?.focus();
          onRemove(item.id, !!neighbour);
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12,2C17.53,2 22,6.47 22,12C22,17.53 17.53,22 12,22C6.47,22 2,17.53 2,12C2,6.47 6.47,2 12,2M15.59,7L12,10.59L8.41,7L7,8.41L10.59,12L7,15.59L8.41,17L12,13.41L15.59,17L17,15.59L13.41,12L17,8.41L15.59,7Z"
          />
        </svg>
      </Button>
    </li>
  );
});

const Setup = ({
  onStartSort,
  onImport,
  title,
  list,
  initialListSize,
  setList,
  getListOnce,
  setGetListOnce,
  getItemDraft,
  onItemDraftChange,
  setEditTitle,
  validatedDraft,
  addItemRef,
}: SetupProps) => {
  const [importOpen, setImportOpen] = useState(false);
  const [exportDraft, setExportDraft] = useState<ListDraft>();
  const [validationError, setValidationError] = useState<string>();
  const [inputVersion, setInputVersion] = useState(0);
  const [page, setPage] = useState(0);
  // A new first item means an add, an import, a reset or another list:
  // all of them start from the first page, where new items appear.
  const firstId = list[0]?.id;
  const [pageOwner, setPageOwner] = useState(firstId);
  if (pageOwner !== firstId) {
    setPageOwner(firstId);
    setPage(0);
  }
  // Clamp when removals or a reset shorten the list below this page.
  const lastPage = Math.max(0, Math.ceil(list.length / EDITOR_PAGE) - 1);
  const shownPage = Math.min(page, lastPage);
  const pageStart = shownPage * EDITOR_PAGE;
  const listRef = useRef<HTMLUListElement>(null);
  // After paging, the first new row is scrolled into view (above the
  // sticky bar); focus stays on the pager.
  const scrollAfterPageRef = useRef(false);
  useLayoutEffect(() => {
    if (!scrollAfterPageRef.current) return;
    scrollAfterPageRef.current = false;
    const row = listRef.current?.firstElementChild;
    if (!row) return;
    const top = row.getBoundingClientRect().top;
    // Below the editor's own controls, unless those are already in view.
    if (top < 0 || top > window.innerHeight / 2)
      window.scrollBy({ top: top - 16 });
  });
  const showPage = (next: number) => {
    scrollAfterPageRef.current = true;
    setPage(next);
  };
  const ownAddItemRef = useRef<HTMLInputElement>(null);
  const setupRef = addItemRef ?? ownAddItemRef;
  // Removing the only row on a page moves to the page before it; focus
  // follows to its last row (or the add field once the list is empty).
  const focusAfterRemoveRef = useRef(false);
  useLayoutEffect(() => {
    if (!focusAfterRemoveRef.current) return;
    focusAfterRemoveRef.current = false;
    const buttons =
      listRef.current?.querySelectorAll<HTMLElement>(".home-removeItem");
    (buttons?.[buttons.length - 1] ?? setupRef.current)?.focus();
  });
  const importer = useFeatureRequest(loadImport);
  const exporter = useFeatureRequest(loadExport);
  const sorter = useFeatureRequest(loadSort);
  const ListImportDialog = importer.module?.default;
  const ListExportDialog = exporter.module?.default;
  const currentDraft = useMemo(
    () => ({ title, items: list.map(({ value }) => ({ value })) }),
    [title, list]
  );
  const exportSnapshotRef = useRef<ListDraft>(undefined);
  const latestStartRef = useRef<
    (module: Awaited<ReturnType<typeof loadSort>>, resume: boolean) => void
  >(() => {});
  const resumeRequestRef = useRef(false);
  // The last title/list pair that passed, so Start and its post-download
  // preflight don't validate an unchanged 1,000-item draft twice.
  const lastValidRef = useRef<{ title: string; list: ListItem[] }>(undefined);
  const progressId = useId();
  const clearedId = useId();
  const startNoteId = useId();
  // Bumped when another tab saves or clears progress, so the Resume prompt
  // never offers a save that has since moved on.
  const [progressRevision, setProgressRevision] = useState(0);
  useEffect(
    () => subscribeSortProgress(() => setProgressRevision((r) => r + 1)),
    []
  );
  // Read fresh on mount, so returning from a sort shows its latest save.
  // Hashing is skipped entirely while nothing is saved.
  const savedProgress = useMemo(
    () =>
      progressRevision >= 0 && list.length >= 2 && hasSortProgress()
        ? loadSortProgress(sortProgressKey(list.map(({ value }) => value)))
        : null,
    [list, progressRevision]
  );
  // Start makes a share link, except for an unchanged shared list, which
  // already has one.
  const createsLink =
    !savedProgress &&
    list.length >= 2 &&
    !validationError &&
    !(getListOnce && initialListSize === list.length);
  const openImport = () => {
    void importer.request(() => setImportOpen(true));
  };
  const openExport = () => {
    void exporter.request(() => setExportDraft(exportSnapshotRef.current));
  };

  const checkList = () => {
    setValidationError(undefined);
    if (list.length < 2) {
      setValidationError("Include at least two items to start sorting.");
      return false;
    }

    // fetched a list and it's the same list
    if (getListOnce && initialListSize === list.length) return true;
    // Same draft identity as one already validated: nothing changed.
    for (const valid of [lastValidRef.current, validatedDraft]) {
      if (valid?.list === list && valid.title === title) return true;
    }
    const result = v.safeParse(CreateListSchema, currentDraft);
    if (!result.success) {
      setValidationError(result.issues.map((issue) => issue.message).join(" "));
      return false;
    }
    lastValidRef.current = { title, list };
    return true;
  };
  // Read the latest editor state after a delayed download, then repeat preflight.
  useLayoutEffect(() => {
    latestStartRef.current = (module, resume) => {
      if (!checkList()) return;
      onStartSort(module, currentDraft, resume);
      window.scrollTo({ top: 0 });
    };
  });
  const start = (resume = resumeRequestRef.current) => {
    resumeRequestRef.current = resume;
    if (!checkList()) return;
    void sorter.request((module) => {
      latestStartRef.current(module, resume);
    });
  };

  // The rows Clear list removed, offered back until something is added.
  const [cleared, setCleared] = useState<ListItem[]>();
  const undoable = cleared && list.length === 0 ? cleared : undefined;
  const undoRef = useRef<HTMLButtonElement>(null);
  const clearRef = useRef<HTMLButtonElement>(null);
  const focusAfterClearRef = useRef<"undo" | "clear" | null>(null);
  useLayoutEffect(() => {
    const target = focusAfterClearRef.current;
    if (!target) return;
    focusAfterClearRef.current = null;
    (target === "undo" ? undoRef : clearRef).current?.focus();
  });
  const clearList = () => {
    setEditTitle(false);
    setValidationError(undefined);
    setCleared(list);
    setList([]);
    focusAfterClearRef.current = "undo";
  };
  const undoClear = () => {
    if (!undoable) return;
    // The same rows (and array), so an unchanged shared list keeps its link.
    setList(undoable);
    setCleared(undefined);
    focusAfterClearRef.current = "clear";
  };

  const addItemToList = useCallback(
    (value: string) => {
      setList((prev: ListItem[]) => [
        { id: crypto.randomUUID(), value },
        ...prev,
      ]);
      // try resetting getListOnce assuming new items considers it a different list
      setGetListOnce(false);
    },
    [setList, setGetListOnce]
  );

  const updateItem = useCallback(
    (id: string, value: string) => {
      setList((previous) =>
        previous.map((item) => (item.id === id ? { ...item, value } : item))
      );
      setGetListOnce(false);
    },
    [setList, setGetListOnce]
  );

  const removeItem = useCallback(
    (id: string, focused: boolean) => {
      if (!focused) focusAfterRemoveRef.current = true;
      setList((previous) => previous.filter((item) => item.id !== id));
      setGetListOnce(false);
    },
    [setList, setGetListOnce]
  );

  return (
    <>
      <AddItemInput
        key={inputVersion}
        inputRef={setupRef}
        getItemDraft={getItemDraft}
        onItemDraftChange={onItemDraftChange}
        onAdd={addItemToList}
      />
      <div className="home-listUtilities" role="group" aria-label="List tools">
        <Button
          className="home-listUtility"
          aria-disabled={importer.loading}
          onClick={openImport}
        >
          Import list
        </Button>
        <Button
          className="home-listUtility"
          aria-disabled={exporter.loading}
          onClick={() => {
            if (exporter.loading) return;
            // Controlled editors commit on every input, including paste and IME.
            if (
              document.activeElement instanceof HTMLElement &&
              document.activeElement.matches("input, textarea")
            )
              document.activeElement.blur();
            exportSnapshotRef.current = currentDraft;
            openExport();
          }}
        >
          Export list
        </Button>
        {list.length > 0 && (
          <Button
            ref={clearRef}
            className="home-listUtility"
            onClick={clearList}
          >
            Clear list
          </Button>
        )}
      </div>
      {undoable && (
        <div className="home-cleared">
          <p id={clearedId} role="status">
            Cleared {undoable.length.toLocaleString()}{" "}
            {undoable.length === 1 ? "item" : "items"}.
          </p>
          <Button
            ref={undoRef}
            className="home-listUtility home-undo"
            aria-describedby={clearedId}
            onClick={undoClear}
          >
            Undo
          </Button>
        </div>
      )}
      <FeatureLoadStatus
        name="import"
        {...importer}
        onCancel={importer.cancel}
        onRetry={openImport}
      />
      <FeatureLoadStatus
        name="export"
        {...exporter}
        onCancel={exporter.cancel}
        onRetry={openExport}
      />
      <FeatureLoadStatus
        name="sorting"
        {...sorter}
        onCancel={sorter.cancel}
        onRetry={() => start()}
      />
      <ul className="home-listTable" ref={listRef}>
        {list.slice(pageStart, pageStart + EDITOR_PAGE).map((item, offset) => (
          <ItemRow
            key={item.id}
            item={item}
            index={pageStart + offset}
            onChange={updateItem}
            onRemove={removeItem}
          />
        ))}
      </ul>
      {/* Paging and Start stay in reach: once the rows outgrow the screen,
          this bar sticks to the bottom edge. */}
      <div
        className="home-actionBar"
        data-sticky={list.length > STICKY_MIN_ITEMS || undefined}
      >
        {list.length > EDITOR_PAGE ? (
          <ListPager
            label="items"
            page={shownPage}
            pageSize={EDITOR_PAGE}
            count={list.length}
            onPage={showPage}
            compact
            jump
          />
        ) : (
          list.length > 0 && (
            <p className="home-count">
              {list.length.toLocaleString()}{" "}
              {list.length === 1 ? "item" : "items"}
            </p>
          )
        )}
        {list.length < 2 && !validationError && (
          <p className="home-hint">Add at least two items to start ranking.</p>
        )}
        {validationError && (
          <p className="home-inputErrorMessage" role="alert">
            {validationError}
          </p>
        )}
        {createsLink && (
          <p className="home-hint home-startNote" id={startNoteId}>
            Starting creates a shareable link to this list. Your choices stay on
            this device.
          </p>
        )}
        {savedProgress && (
          <p className="home-progress" id={progressId}>
            {savedProgress.finished
              ? "You finished ranking this list."
              : `In progress: Battle #${savedProgress.battle} · ${savedProgress.percent}% sorted.`}
          </p>
        )}
        <div className="home-listButtons">
          {savedProgress && (
            <button
              className="home-reset"
              onClick={() => start(false)}
              aria-disabled={sorter.loading}
            >
              Start over
            </button>
          )}
          <button
            className="home-start"
            onClick={() => start(!!savedProgress)}
            aria-disabled={sorter.loading}
            aria-busy={sorter.loading}
            aria-describedby={
              savedProgress ? progressId : createsLink ? startNoteId : undefined
            }
          >
            {!savedProgress
              ? "Start ranking"
              : savedProgress.finished
                ? "View results"
                : "Resume"}
          </button>
        </div>
      </div>
      {importOpen && ListImportDialog && (
        <ListImportDialog
          current={currentDraft}
          onClose={() => setImportOpen(false)}
          onApply={(draft, mode, progress, combined) => {
            // Saved before the list changes, so Resume appears with it.
            if (
              progress &&
              !saveSortProgress(
                sortProgressKey(draft.items.map(({ value }) => value)),
                progress
              )
            )
              toast.error(
                "The list was imported, but its sort progress couldn't be saved on this device."
              );
            onImport(draft, mode, combined);
            setInputVersion((version) => version + 1);
            setImportOpen(false);
            requestAnimationFrame(() => setupRef.current?.focus());
          }}
        />
      )}
      {exportDraft && ListExportDialog && (
        <ListExportDialog
          draft={exportDraft}
          progress={savedProgress}
          onClose={() => setExportDraft(undefined)}
        />
      )}
    </>
  );
};

export default Setup;
