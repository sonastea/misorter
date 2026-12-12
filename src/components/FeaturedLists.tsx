import { Description, DialogTitle, Radio, RadioGroup } from "@headlessui/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Icon, closePath } from "@/components/Icon";
import type { FeaturedPreview, List } from "@router/listing";
import { useNavigate } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";

/** Where "Open selected list" stands with the chosen list. */
type Opening = "loading" | "failed" | "missing";

const describe = ({ itemCount, preview }: FeaturedPreview) =>
  [`${itemCount} ${itemCount === 1 ? "item" : "items"}`, ...preview].join(
    " · "
  );

const FeaturedLists = ({
  data,
  isFetching,
  onRefresh,
  open,
  toggleOpen,
  selectedList,
  setSelectedList,
  updateList,
  prefetchList,
  loadList,
  replaces = 0,
}: {
  data: FeaturedPreview[] | undefined;
  isFetching: boolean;
  onRefresh: () => void;
  open: boolean;
  toggleOpen: () => void;
  selectedList: string;
  setSelectedList: (label: string) => void;
  updateList: (data: List) => void;
  /** Starts loading a full list the user is likely to choose. */
  prefetchList: (label: string) => void;
  /** The full list (reusing a prefetch), or null if it no longer exists. */
  loadList: (label: string) => Promise<List | null>;
  /** Items in an edited draft that opening a list would replace. */
  replaces?: number;
}) => {
  const navigate = useNavigate();
  const [opening, setOpening] = useState<Opening | null>(null);
  // Opening a list replaces an edited draft only after a second, explicit press.
  const [confirming, setConfirming] = useState(false);
  const confirmId = useId();
  const tryRef = useRef<HTMLButtonElement>(null);
  // Lists deleted since the previews were ranked, found on choosing one.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  // Bumped whenever a pending load stops mattering (new choice, closing).
  const requestRef = useRef(0);
  const lists = data?.filter((list) => !removed.has(list.label));
  const loading = opening === "loading";
  const hasSelection = lists?.some((list) => list.label === selectedList);

  const close = () => {
    requestRef.current++;
    setOpening(null);
    setConfirming(false);
    toggleOpen();
  };

  const choose = (label: string) => {
    requestRef.current++;
    setOpening(null);
    setConfirming(false);
    setSelectedList(label);
    prefetchList(label);
  };

  const tryList = async () => {
    const label = selectedList;
    if (!hasSelection) return;
    if (replaces > 0 && !confirming) {
      setConfirming(true);
      return;
    }
    const request = ++requestRef.current;
    setOpening("loading");
    let list: List | null;
    try {
      list = await loadList(label);
    } catch {
      if (requestRef.current === request) setOpening("failed");
      return;
    }
    if (requestRef.current !== request) return;
    if (!list) {
      setRemoved((previous) => new Set(previous).add(label));
      setSelectedList("");
      setOpening("missing");
      return;
    }
    setOpening(null);
    setConfirming(false);
    // Records the FEATURED visit, now that the list has loaded.
    updateList(list);
    toggleOpen();
    void navigate({ to: "/", search: { list: label } });
  };

  return (
    <Dialog
      transition
      open={open}
      onClose={close}
      className="featuredLists-dialog"
    >
      <DialogContent className="featuredLists-panel">
        <div className="featuredLists-header">
          <DialogTitle className="featuredLists-title">
            Trending Lists
          </DialogTitle>
          <div className="flex gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={onRefresh}
              className="featuredLists-close"
              title="Refresh featured lists"
              disabled={isFetching}
            >
              <Icon
                strokeWidth={2}
                className={`featuredLists-closeIcon ${isFetching ? "animate-spin" : ""}`}
                path="M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"
              />

              <span className="sr-only">Refresh featured lists</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={close}
              className="featuredLists-close"
            >
              <Icon
                className="featuredLists-closeIcon"
                strokeWidth={2}
                path={closePath}
              />

              <span className="sr-only">Close featured lists modal</span>
            </Button>
          </div>
        </div>
        {lists?.length === 0 && (
          <p className="featuredLists-empty" role="status">
            No trending lists yet. Refresh to check again.
          </p>
        )}
        <RadioGroup
          className="featuredLists-listContainer"
          value={selectedList}
          onChange={choose}
        >
          {lists?.map((list) => (
            <Radio
              key={list.label}
              value={list.label}
              onPointerEnter={() => prefetchList(list.label)}
              onFocus={() => prefetchList(list.label)}
              className="featuredLists-option"
            >
              {list.title}
              <Description className="text-[0.8125rem] text-light-text-secondary dark:text-dark-text-primary/85 line-clamp-2">
                {describe(list)}
              </Description>
            </Radio>
          ))}
        </RadioGroup>
        <div className="featuredLists-buttonContainer">
          {opening === "failed" && (
            <p className="featuredLists-status" role="alert">
              This list didn&rsquo;t load. Check your connection and try again.
            </p>
          )}
          {opening === "missing" && (
            <p className="featuredLists-status" role="alert">
              That list was just deleted. Choose another one.
            </p>
          )}
          {confirming && (
            <p id={confirmId} className="featuredLists-confirm" role="alert">
              This replaces your current list ({replaces.toLocaleString()}{" "}
              {replaces === 1 ? "item" : "items"}). Export it first if you want
              to keep it.
            </p>
          )}
          <Button
            ref={tryRef}
            onClick={() => void tryList()}
            aria-describedby={confirming ? confirmId : undefined}
            className="featuredLists-try"
            aria-busy={loading}
            disabled={loading || !hasSelection}
          >
            {loading
              ? "Loading list…"
              : opening === "failed"
                ? "Try again"
                : confirming
                  ? "Replace my list"
                  : "Open selected list"}
          </Button>
          {confirming && !loading && (
            <Button
              variant="ghost"
              className="featuredLists-keep"
              onClick={() => {
                setConfirming(false);
                tryRef.current?.focus();
              }}
            >
              Keep my list
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default FeaturedLists;
