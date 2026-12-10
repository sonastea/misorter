import {
  Description,
  Dialog,
  DialogBackdrop,
  DialogPanel,
  DialogTitle,
  Radio,
  RadioGroup,
  Transition,
  TransitionChild,
} from "@headlessui/react";
import type { FeaturedPreview, List } from "@router/listing";
import { useNavigate } from "@tanstack/react-router";
import {
  Dispatch,
  Fragment,
  SetStateAction,
  useId,
  useRef,
  useState,
} from "react";

/** Where "Open selected list" stands with the chosen list. */
type Opening = "loading" | "failed" | "missing";

const describe = ({ itemCount, preview }: FeaturedPreview) =>
  [`${itemCount} ${itemCount === 1 ? "item" : "items"}`, ...preview].join(
    " · "
  );

const FeaturedLists = ({
  data,
  isLoading,
  isFetching,
  onRefresh,
  open,
  toggleOpen,
  selectedList,
  setSelectedList,
  title,
  updateList,
  prefetchList,
  loadList,
  replaces = 0,
}: {
  data: FeaturedPreview[] | undefined;
  isLoading: boolean;
  isFetching: boolean;
  onRefresh: () => void;
  open: boolean;
  toggleOpen: () => void;
  selectedList: string;
  setSelectedList: Dispatch<SetStateAction<string>>;
  title: string;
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
    if (!lists?.some((list) => list.label === label)) return;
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
    <Transition
      as="div"
      show={open}
      enter="transition duration-300 ease-out"
      enterFrom="opacity-0"
      enterTo="opacity-100"
      leave="transition duration-200 ease-out"
      leaveFrom="opacity-100"
      leaveTo="opacity-0"
    >
      <TransitionChild
        as={Fragment}
        enter="transition duration-300 ease-out"
        enterFrom="transform motion-safe:scale-95 opacity-0"
        enterTo="transform scale-100 opacity-100"
        leave="transition duration-200 ease-out"
        leaveFrom="transform scale-100 opacity-100"
        leaveTo="transform motion-safe:scale-95 opacity-0"
      >
        <Dialog open={open} onClose={close} className="featuredLists-dialog">
          <DialogBackdrop
            className="fixed inset-0 bg-white/30 dark:bg-black/30 z-50"
            aria-label="hidden"
          />
          <DialogPanel className="featuredLists-panel">
            <div className="featuredLists-header">
              <DialogTitle className="featuredLists-title">{title}</DialogTitle>
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    onRefresh();
                  }}
                  type="button"
                  className="featuredLists-close ui-focus-visible:ring-once-hover dark:ui-focus-visible:ring-once ui-focus-visible:ring-2 focus:outline-hidden disabled:opacity-50 disabled:cursor-not-allowed"
                  title="Refresh featured lists"
                  disabled={isFetching}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={`featuredLists-closeIcon ${isFetching ? "animate-spin" : ""}`}
                  >
                    <polyline points="23 4 23 10 17 10"></polyline>
                    <polyline points="1 20 1 14 7 14"></polyline>
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
                  </svg>

                  <span className="sr-only">Refresh featured lists</span>
                </button>
                <button
                  onClick={close}
                  type="button"
                  className="featuredLists-close ui-focus-visible:ring-once-hover dark:ui-focus-visible:ring-once ui-focus-visible:ring-2 focus:outline-hidden"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="featuredLists-closeIcon"
                  >
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>

                  <span className="sr-only">Close featured lists modal</span>
                </button>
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
              {isLoading ? (
                <svg
                  className="self-center animate-spin -ml-1 mr-3 h-5 w-5 text-light-text-primary dark:text-dark-text-primary"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  />
                </svg>
              ) : (
                lists?.map((list) => (
                  <Radio
                    key={list.label}
                    value={list.label}
                    onPointerEnter={() => prefetchList(list.label)}
                    onFocus={() => prefetchList(list.label)}
                    className={({ checked }) => {
                      const baseClasses =
                        "featuredLists-option border border-dark-bg-secondary/25 hover:text-once-strong dark:hover:text-once relative justify-between mt-2 dark:bg-dark-bg-tertiary cursor-pointer rounded-lg px-5 py-4 shadow-md outline-offset-2 data-focus:outline-2 data-focus:outline-once-strong dark:data-focus:outline-once";
                      const dynamicClasses = checked
                        ? "text-once-strong dark:text-once ring-1 ring-once-strong dark:ring-once"
                        : "dark:text-dark-text-primary dark:bg-dark-bg-tertiary";

                      return `${baseClasses} ${dynamicClasses}`.trim();
                    }}
                  >
                    {list.title}
                    <Description className="text-[0.8125rem] text-light-text-secondary dark:text-dark-text-primary/85 line-clamp-2">
                      {describe(list)}
                    </Description>
                  </Radio>
                ))
              )}
            </RadioGroup>
            <div className="featuredLists-buttonContainer">
              {opening === "failed" && (
                <p className="featuredLists-status" role="alert">
                  This list didn&rsquo;t load. Check your connection and try
                  again.
                </p>
              )}
              {opening === "missing" && (
                <p className="featuredLists-status" role="alert">
                  That list was just deleted. Choose another one.
                </p>
              )}
              {confirming && (
                <p
                  id={confirmId}
                  className="featuredLists-confirm"
                  role="alert"
                >
                  This replaces your current list ({replaces.toLocaleString()}{" "}
                  {replaces === 1 ? "item" : "items"}). Export it first if you
                  want to keep it.
                </p>
              )}
              <button
                ref={tryRef}
                onClick={() => void tryList()}
                aria-describedby={confirming ? confirmId : undefined}
                className="featuredLists-try ui-focus-visible:ring-light-text-primary dark:ui-focus-visible:ring-dark-text-primary ui-focus-visible:ring-2 focus:outline-hidden"
                aria-busy={loading}
                disabled={
                  isLoading ||
                  loading ||
                  !lists?.some((list) => list.label === selectedList)
                }
              >
                {loading
                  ? "Loading list…"
                  : opening === "failed"
                    ? "Try again"
                    : confirming
                      ? "Replace my list"
                      : "Open selected list"}
              </button>
              {confirming && !loading && (
                <button
                  type="button"
                  className="featuredLists-keep"
                  onClick={() => {
                    setConfirming(false);
                    tryRef.current?.focus();
                  }}
                >
                  Keep my list
                </button>
              )}
            </div>
          </DialogPanel>
        </Dialog>
      </TransitionChild>
    </Transition>
  );
};

export default FeaturedLists;
