import { Icon, addPath, removePath } from "@/components/Icon";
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
import { Textarea } from "@headlessui/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/fields";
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
  onDemo?: () => void;
  onExitDemo?: () => void;
  onStartSort: (
    module: Awaited<ReturnType<typeof loadSort>>,
    draft: ListDraft,
    resume: boolean
  ) => void;
  /** `combined`: the resulting draft, already validated by the dialog. */
  onImport: (draft: ListDraft, mode: ImportMode, combined: ListDraft) => void;
  title: string;
  list: ListItem[];
  sharedItems: boolean;
  setList: (x: ListItem[] | ((prev: ListItem[]) => ListItem[])) => void;
  getItemDraft: () => string;
  onItemDraftChange: (value: string) => void;
  finishEditing: () => void;
  /** A draft already checked on import; Start reuses it while unchanged. */
  validatedDraft?: { title: string; list: ListItem[] };
  /** The add-item field, for focus from outside the editor. */
  addItemRef: RefObject<HTMLInputElement | null>;
  startRef: RefObject<HTMLButtonElement | null>;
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
        size="icon"
        className="home-inputButton"
        onClick={add}
      >
        <Icon filled path={addPath} />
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
        variant="ghost"
        size="icon"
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
        <Icon filled path={removePath} />
      </Button>
    </li>
  );
});

function RankingDemo({ onStart }: { onStart: () => void }) {
  return (
    <section className="home-demo">
      <h2>Which song comes out on top?</h2>
      <p className="home-hint">
        Pick your favorite in each matchup to rank six 2nd and 3rd gen K-pop
        songs that earned a Perfect All-Kill (PAK).
      </p>
      <Button variant="outline" onClick={onStart}>
        Try the K-pop demo
      </Button>
    </section>
  );
}

const Setup = ({
  onDemo,
  onExitDemo,
  onStartSort,
  onImport,
  title,
  list,
  sharedItems,
  setList,
  getItemDraft,
  onItemDraftChange,
  finishEditing,
  validatedDraft,
  addItemRef,
  startRef,
}: SetupProps) => {
  const demo = !!onExitDemo;
  useEffect(() => {
    if (demo) startRef.current?.focus({ preventScroll: true });
  }, [demo, startRef]);
  const [exportDraft, setExportDraft] = useState<ListDraft>();
  const [validationError, setValidationError] = useState<string>();
  const [inputVersion, setInputVersion] = useState(0);
  useEffect(() => {
    // Follow the dialog's focus restoration before the next input event.
    if (inputVersion) queueMicrotask(() => addItemRef.current?.focus());
  }, [inputVersion, addItemRef]);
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
  // Removing the only row on a page moves to the page before it; focus
  // follows to its last row (or the add field once the list is empty).
  const focusAfterRemoveRef = useRef(false);
  useLayoutEffect(() => {
    if (!focusAfterRemoveRef.current) return;
    focusAfterRemoveRef.current = false;
    const buttons =
      listRef.current?.querySelectorAll<HTMLElement>(".home-removeItem");
    (buttons?.[buttons.length - 1] ?? addItemRef.current)?.focus();
  });
  const importer = useFeatureRequest(loadImport);
  const exporter = useFeatureRequest(loadExport);
  const ListImportDialog = importer.module?.default;
  const ListExportDialog = exporter.module?.default;
  const currentDraft = useMemo(
    () => ({ title, items: list.map(({ value }) => ({ value })) }),
    [title, list]
  );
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
  useEffect(() => {
    if (!demo)
      return subscribeSortProgress(() => setProgressRevision((r) => r + 1));
  }, [demo]);
  // Read fresh on mount, so returning from a sort shows its latest save.
  // Hashing is skipped entirely while nothing is saved.
  const savedProgress = useMemo(
    () =>
      !demo && progressRevision >= 0 && list.length >= 2 && hasSortProgress()
        ? loadSortProgress(sortProgressKey(list.map(({ value }) => value)))
        : null,
    [demo, list, progressRevision]
  );
  // Start makes a share link, except for an unchanged shared list, which
  // already has one.
  const createsLink =
    !demo &&
    !savedProgress &&
    list.length >= 2 &&
    !validationError &&
    !sharedItems;
  const demoReady = demo && list.length >= 2 && !validationError;
  const checkList = () => {
    setValidationError(undefined);
    if (list.length < 2) {
      setValidationError("Include at least two items to start sorting.");
      return false;
    }

    if (sharedItems) return true;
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
  const sorter = useFeatureRequest(loadSort, (module) => {
    if (!checkList()) return;
    onStartSort(module, currentDraft, resumeRequestRef.current);
    window.scrollTo({ top: 0 });
  });
  const start = (resume = resumeRequestRef.current) => {
    if (sorter.loading || !checkList()) return;
    resumeRequestRef.current = resume;
    void sorter.open();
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
    finishEditing();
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
      const item = { id: crypto.randomUUID(), value };
      setList((prev) => [item, ...prev]);
    },
    [setList]
  );

  const updateItem = useCallback(
    (id: string, value: string) => {
      setList((previous) =>
        previous.map((item) => (item.id === id ? { ...item, value } : item))
      );
    },
    [setList]
  );

  const removeItem = useCallback(
    (id: string, focused: boolean) => {
      if (!focused) focusAfterRemoveRef.current = true;
      setList((previous) => previous.filter((item) => item.id !== id));
    },
    [setList]
  );

  return (
    <>
      <AddItemInput
        key={inputVersion}
        inputRef={addItemRef}
        getItemDraft={getItemDraft}
        onItemDraftChange={onItemDraftChange}
        onAdd={addItemToList}
      />
      <div className="home-listUtilities" role="group" aria-label="List tools">
        {onExitDemo ? (
          <Button variant="ghost" size="sm" onClick={onExitDemo}>
            Exit demo
          </Button>
        ) : (
          <Button
            data-tour-import
            variant="ghost"
            size="sm"
            aria-disabled={importer.loading}
            onClick={importer.open}
          >
            Import list
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          aria-disabled={exporter.loading}
          onClick={() => {
            if (exporter.loading) return;
            // Controlled editors commit on every input, including paste and IME.
            if (
              document.activeElement instanceof HTMLElement &&
              document.activeElement.matches("input, textarea")
            )
              document.activeElement.blur();
            setExportDraft(currentDraft);
            void exporter.open();
          }}
        >
          Export list
        </Button>
        {list.length > 0 && (
          <Button ref={clearRef} variant="ghost" size="sm" onClick={clearList}>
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
            variant="ghost"
            size="sm"
            className="home-undo"
            aria-describedby={clearedId}
            onClick={undoClear}
          >
            Undo
          </Button>
        </div>
      )}
      <FeatureLoadStatus name="import" {...importer} />
      <FeatureLoadStatus name="export" {...exporter} />
      <FeatureLoadStatus name="sorting" {...sorter} onRetry={() => start()} />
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
        {demoReady && (
          <p
            className="home-hint home-startNote home-demoNote"
            id={startNoteId}
            role="status"
          >
            Demo ready. Press <strong>Start</strong> to compare songs in pairs.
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
            <Button
              variant="outline"
              size="lg"
              onClick={() => start(false)}
              aria-disabled={sorter.loading}
            >
              Start over
            </Button>
          )}
          <Button
            ref={startRef}
            size="lg"
            onClick={() => start(!!savedProgress)}
            aria-disabled={sorter.loading}
            aria-busy={sorter.loading}
            aria-describedby={
              savedProgress
                ? progressId
                : createsLink || demoReady
                  ? startNoteId
                  : undefined
            }
          >
            {!savedProgress
              ? "Start"
              : savedProgress.finished
                ? "View results"
                : "Resume"}
          </Button>
        </div>
      </div>
      {onDemo && !undoable && !ListImportDialog && !ListExportDialog && (
        <RankingDemo onStart={onDemo} />
      )}
      {ListImportDialog && (
        <ListImportDialog
          current={currentDraft}
          onClose={importer.close}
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
            importer.close();
          }}
        />
      )}
      {exportDraft && ListExportDialog && (
        <ListExportDialog
          draft={exportDraft}
          progress={savedProgress}
          onClose={exporter.close}
        />
      )}
    </>
  );
};

export default Setup;
