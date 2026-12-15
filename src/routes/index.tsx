import type { List } from "@router/listing";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import FeatureLoadStatus from "@/components/FeatureLoadStatus";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "@/utils/notify";
import { tipDismissal } from "@/utils/tip-dismissal";
import ListItemsSkeletonLoader from "@/components/ListItemsSkeletonLoader";
import ListTitle from "@/components/ListTitle";
import ListTitleEdit from "@/components/ListTitleEdit";
import UsageTips, { quickTips } from "@/components/UsageTips";
import { Dialog, DialogPanel } from "@headlessui/react";
import { useFeatureRequest } from "@/hooks/useFeatureRequest";
import TrendingTip from "@/components/TrendingTip";
import Setup from "@/components/Setup";
import { type loadSort, loadTour } from "@/utils/feature-loaders";
import FeaturedLists from "@/components/FeaturedLists";
import FeaturedListsToggle from "@/components/FeaturedListsToggle";
import NoticeBanner from "@/components/NoticeBanner";
import HeaderActions from "@/components/HeaderActions";
import { trpc, queryClient } from "@utils/trpc";
import { importedItems, type ImportMode } from "@/utils/list-transfer/draft";
import { type ListDraft } from "@/utils/list-transfer/schema";

export type ListItem = {
  id: string;
  value: string;
};

const demoTitle = "K-pop Perfect All-Kills";
const demoTour = tipDismissal("misorter:demo-tour-dismissed:v1");
const demoSongs = [
  "IU — Good Day",
  "TWICE — CHEER UP",
  "BIGBANG — BLUE",
  "BTS — Dynamite",
  "2NE1 — I Am the Best",
  "BLACKPINK — DDU-DU DDU-DU",
].map((value) => ({ id: value, value }));

type ShareRequest = {
  list: ListItem[];
  title: string;
  sourceLabel?: string;
};

const manualRefresh = {
  refetchOnMount: false,
  refetchInterval: false,
  refetchOnReconnect: false,
  refetchOnWindowFocus: false,
  retry: false,
} as const;

type IndexSearch = {
  list?: string;
  code?: string;
  state?: string;
};

// Featured lists arrive as previews. The full list loads through the same
// `listing.get` query the page uses for ?list=, so a prefetch (on hover, focus
// or selection) is what "Open selected list" then reads, and the cache entry is
// already there when the URL changes.
const featuredListQuery = (label: string) => ({
  ...trpc.listing.get.queryOptions({ label }),
  retry: false,
});
const prefetchFeaturedList = (label: string) => {
  void queryClient.prefetchQuery(featuredListQuery(label));
};
const loadFeaturedList = (label: string) =>
  queryClient.fetchQuery(featuredListQuery(label));

export const Route = createFileRoute("/")({
  component: Home,
  validateSearch: (search: Record<string, unknown>): IndexSearch => ({
    // A string as written (the router's parseSearch keeps it raw).
    list: typeof search.list === "string" ? search.list : undefined,
    code: search.code as string | undefined,
    state: search.state as string | undefined,
  }),
});

function Home() {
  const { list: listLabel, code, state } = Route.useSearch();
  const navigate = useNavigate();

  const [title, setTitle] = useState("misorter");
  const [editingFrom, setEditingFrom] = useState<string>();
  const editTitle = editingFrom !== undefined;
  const finishEditing = () => setEditingFrom(undefined);
  const [list, setList] = useState<ListItem[]>([]);
  const [demo, setDemo] = useState(false);
  // Keep the draft across Setup remounts without rendering Home on each key.
  const itemDraftRef = useRef("");
  const [hasItemDraft, setHasItemDraft] = useState(false);
  const getItemDraft = useCallback(() => itemDraftRef.current, []);
  const onItemDraftChange = useCallback((value: string) => {
    const wasEmpty = itemDraftRef.current.length === 0;
    itemDraftRef.current = value;
    if (wasEmpty !== (value.length === 0)) setHasItemDraft(value.length > 0);
  }, []);
  const [sorting, setSorting] = useState<{
    Sort: Awaited<ReturnType<typeof loadSort>>["default"];
    resume: boolean;
  }>();
  // Edits replace the array. Undo Clear restores it, including its shared link.
  const [shared, setShared] = useState<{
    label: string;
    title: string;
    list: ListItem[];
  }>();
  // An applied import was validated as a whole; Start can reuse that while
  // the title and list keep the identities set here.
  const [validatedDraft, setValidatedDraft] = useState<{
    title: string;
    list: ListItem[];
  }>();
  const detachedLabelRef = useRef<string | undefined>(undefined);

  const focusTitleRef = useRef(false);
  const titleRegionRef = useRef<HTMLDivElement>(null);
  const tipsRef = useRef<HTMLElement>(null);
  const addItemRef = useRef<HTMLInputElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const trendingButtonRef = useRef<HTMLButtonElement>(null);
  const [tipsDismissed, setTipsDismissed] = useState(quickTips.isDismissed);
  const [tipsReady, setTipsReady] = useState(false);
  const tour = useFeatureRequest(loadTour);
  const QuickTour = tour.module?.default;
  const tourOpen = tour.loading || tour.error || !!QuickTour;
  // Only one automatic introduction per visit. Trending discovery can wait
  // until the next visit after the general tips have been dismissed.
  const [allowFeaturedDiscovery] = useState(tipsDismissed);
  const dismissUsageTips = useCallback(() => {
    quickTips.dismiss();
    setTipsDismissed(true);
  }, []);
  // Featured Lists
  const [selectedList, setSelectedList] = useState<string>("");
  // The dialog opens once the user asked for it and the data is in hand.
  const [featuredRequested, setFeaturedRequested] = useState(false);
  const featured = useQuery({
    ...trpc.listing.getFeatured.queryOptions(),
    ...manualRefresh,
  });
  const featuredReady = featured.data !== undefined;
  const open = featuredRequested && featuredReady;

  const { data, isFetching, isError, refetch } = useQuery({
    ...trpc.listing.get.queryOptions({ label: listLabel ?? "" }),
    ...manualRefresh,
    enabled: !!listLabel,
  });

  const { mutate: recordVisit } = useMutation(
    trpc.listing.createVisit.mutationOptions()
  );
  const rememberSharedList = useCallback(
    (data: List, rows: ListItem[], source: "NEW" | "URL" | "FEATURED") => {
      // Seed the query before navigating, without replacing the editor's rows.
      const { label, title } = data;
      queryClient.setQueryData(featuredListQuery(label).queryKey, data);
      setShared({ label, title, list: rows });
      recordVisit({ label, source });
    },
    [recordVisit]
  );
  // Persistence outlives Setup, but only the unchanged draft may adopt its link.
  const createList = useMutation(trpc.listing.create.mutationOptions());
  const activeShareRequestRef = useRef<ShareRequest | null>(null);
  const [shareRequest, setShareRequest] = useState<ShareRequest | null>(null);
  useLayoutEffect(
    () => () => {
      activeShareRequestRef.current = null;
    },
    [list, title, listLabel]
  );
  const sharedItems = shared?.list === list;
  const shareLabel =
    sharedItems && shared.title === title ? shared.label : undefined;
  const sharePending =
    createList.isPending &&
    shareRequest?.list === list &&
    shareRequest.title === title &&
    shareRequest.sourceLabel === listLabel;

  const startSorting = (
    module: Awaited<ReturnType<typeof loadSort>>,
    draft: ListDraft,
    resume: boolean
  ) => {
    setSorting({ Sort: module.default, resume });
    if (demo || shareLabel || activeShareRequestRef.current) return;

    const request = { list, title, sourceLabel: listLabel };
    activeShareRequestRef.current = request;
    setShareRequest(request);
    createList.mutate(draft, {
      onSuccess: (created) => {
        if (activeShareRequestRef.current !== request) return;
        activeShareRequestRef.current = null;
        setShareRequest(null);
        // Block the previous URL's data until navigation commits the new label.
        detachedLabelRef.current = listLabel;
        rememberSharedList(created, list, "NEW");
        void navigate({
          to: "/",
          search: (previous) => ({ ...previous, list: created.label }),
        });
        toast.success("Successfully created link to list.");
      },
      onError: (error) => {
        if (activeShareRequestRef.current !== request) return;
        activeShareRequestRef.current = null;
        setShareRequest(null);
        toast.error(
          error.data?.code === "TOO_MANY_REQUESTS"
            ? "Too many links created. Try again in a minute. You can keep sorting."
            : "Unable to create link to list. You can keep sorting."
        );
      },
    });
  };

  const emptyEditor =
    !demo &&
    !listLabel &&
    !shared &&
    !code &&
    !sorting &&
    !isFetching &&
    !editTitle &&
    !open &&
    list.length === 0 &&
    !hasItemDraft;
  const canShowUsageTips = !tipsDismissed && emptyEditor;
  const loadDemo = () => {
    if (!emptyEditor || title !== "misorter") return;
    dismissUsageTips();
    setDemo(true);
    setTitle(demoTitle);
    setList(demoSongs);
    window.scrollTo({ top: 0 });
  };
  const exitDemo = () => {
    setSorting(undefined);
    setDemo(false);
    setTitle("misorter");
    setList([]);
    onItemDraftChange("");
    window.scrollTo({ top: 0 });
    requestAnimationFrame(() =>
      addItemRef.current?.focus({ preventScroll: true })
    );
  };
  const openTour = () => {
    dismissUsageTips();
    void tour.open();
  };
  const closeTour = () => {
    if (demo && !sorting) {
      if (QuickTour) demoTour.dismiss();
      // The automatic tour's original trigger disappeared with the empty editor.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) startRef.current?.focus();
      });
    }
    tour.close();
  };

  useEffect(() => {
    if (!canShowUsageTips) return;
    // Tips sit below the editor, so keyboard users can Tab past the
    // controls to reach them; only a pointer elsewhere dismisses them.
    const handleOutsideInteraction = (event: Event) => {
      if (
        event.target instanceof Node &&
        !titleRegionRef.current?.contains(event.target) &&
        !tipsRef.current?.contains(event.target)
      ) {
        dismissUsageTips();
      }
    };
    const timer = window.setTimeout(() => setTipsReady(true), 1000);
    document.addEventListener("pointerdown", handleOutsideInteraction);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", handleOutsideInteraction);
    };
  }, [canShowUsageTips, dismissUsageTips]);

  const toggleFeaturedLists = () => {
    dismissUsageTips();
    setFeaturedRequested(!open);
    if (!open && !featuredReady && !featured.isFetching)
      void featured.refetch();
  };

  const applyServerList = useCallback(
    (serverData: List, source: "URL" | "FEATURED") => {
      setDemo(false);
      const rows = importedItems([], serverData, "replace");
      rememberSharedList(serverData, rows, source);
      setList(rows);
      setTitle(serverData.title);
      setEditingFrom((previous) =>
        previous === undefined ? undefined : serverData.title
      );
    },
    [rememberSharedList]
  );

  const selectFeaturedList = useCallback(
    (data: List) => {
      detachedLabelRef.current = undefined;
      applyServerList(data, "FEATURED");
    },
    [applyServerList]
  );

  const applyImportedList = (
    imported: ListDraft,
    mode: ImportMode,
    combined: ListDraft
  ) => {
    // Block the old response immediately, before the router commits its search update.
    detachedLabelRef.current = listLabel;
    const nextList = importedItems(list, imported, mode);
    setList(nextList);
    setValidatedDraft({ title: combined.title, list: nextList });
    setTitle(combined.title);
    onItemDraftChange("");
    finishEditing();
    setShared(undefined);
    setSelectedList("");
    void navigate({
      to: "/",
      search: (previous) => ({ ...previous, list: undefined }),
      replace: true,
    });
  };

  useEffect(() => {
    const backUrl = sessionStorage.getItem("back-url");
    if (code && state) {
      if (state === sessionStorage.getItem("state")) {
        sessionStorage.setItem("twitch_auth_code", code.toString());
        sessionStorage.removeItem("state");
      }
      if (backUrl) {
        navigate({ to: backUrl });
        sessionStorage.removeItem("back-url");
      }
    }
  }, [code, state, navigate]);

  const cancelSharedList = () =>
    void navigate({
      to: "/",
      search: (p) => ({ ...p, list: undefined }),
    });

  // A layout effect, so the editor's first paint already holds the list:
  // painting it empty for a frame first moved Start and the title (CLS).
  useLayoutEffect(() => {
    if (!listLabel) {
      detachedLabelRef.current = undefined;
      return;
    }
    if (
      !data?.label ||
      !data.items ||
      data.label !== listLabel ||
      detachedLabelRef.current === data.label
    )
      return;
    if (shared?.label === data.label) return;
    // Intentional editable-copy sync: server data -> local list state, once per label.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    applyServerList(data, "URL");
  }, [data, listLabel, shared, applyServerList]);

  const sharedListStatus = (
    <FeatureLoadStatus
      name="shared list"
      loading={isFetching}
      error={!isFetching && isError}
      onRetry={() => void refetch()}
      onCancel={cancelSharedList}
    />
  );

  return (
    <>
      <NoticeBanner />
      <div className="home-container">
        <main className="home-main">
          <header className="home-header" data-editing={editTitle || undefined}>
            {!demo && (
              <FeaturedListsToggle
                toggleFeaturedLists={toggleFeaturedLists}
                open={open}
                loading={
                  featuredRequested && featured.isFetching && !featuredReady
                }
                failed={featuredRequested && featured.isError && !featuredReady}
                buttonRef={trendingButtonRef}
              />
            )}
            {demo ? (
              <h1 className="home-title home-demoTitle">
                {title} <span className="home-demoRibbon">Demo</span>
              </h1>
            ) : editTitle ? (
              <ListTitleEdit
                title={title}
                setTitle={setTitle}
                oldTitle={editingFrom}
                onDone={finishEditing}
              />
            ) : (
              <ListTitle
                title={title}
                onEdit={() => {
                  setEditingFrom(title);
                  focusTitleRef.current = true;
                }}
                focusRef={focusTitleRef}
                containerRef={titleRegionRef}
                showTips={tourOpen || (canShowUsageTips && tipsReady)}
                onDismissTips={dismissUsageTips}
              />
            )}

            <HeaderActions
              onTour={editTitle || isFetching ? undefined : openTour}
            />
          </header>
          {tourOpen && (
            <Dialog open onClose={closeTour} className="tour">
              {QuickTour ? (
                <QuickTour
                  sorting={!!sorting}
                  demo={demo}
                  onClose={closeTour}
                  onDemo={() => {
                    demoTour.dismiss();
                    tour.close();
                    loadDemo();
                  }}
                />
              ) : (
                <DialogPanel className="home-tourLoading">
                  <FeatureLoadStatus
                    name="tour"
                    {...tour}
                    onCancel={closeTour}
                  />
                </DialogPanel>
              )}
            </Dialog>
          )}
          {listLabel && !sorting && !isFetching && sharedListStatus}
          {listLabel && data === null && !isFetching && (
            <p className="home-inputErrorMessage" role="alert">
              This list is no longer available. Start a new one below.
            </p>
          )}
          {isFetching && <ListItemsSkeletonLoader status={sharedListStatus} />}

          {!isFetching && !sorting && (
            <Setup
              key={demo ? "demo" : "editor"}
              onDemo={
                emptyEditor && title === "misorter"
                  ? () => {
                      loadDemo();
                      if (!demoTour.isDismissed()) void tour.open();
                    }
                  : undefined
              }
              onExitDemo={demo ? exitDemo : undefined}
              onStartSort={startSorting}
              onImport={applyImportedList}
              {...{
                title,
                sharedItems,
                list,
                setList,
                getItemDraft,
                onItemDraftChange,
                finishEditing,
                validatedDraft,
                addItemRef,
                startRef,
              }}
            />
          )}
          {!isFetching &&
            !sorting &&
            (canShowUsageTips && tipsReady ? (
              <UsageTips
                onTour={openTour}
                onDismiss={dismissUsageTips}
                returnFocusRef={addItemRef}
                panelRef={tipsRef}
              />
            ) : (
              <TrendingTip
                show={
                  allowFeaturedDiscovery &&
                  !demo &&
                  !tourOpen &&
                  !!featured.data?.length &&
                  !open &&
                  !listLabel &&
                  !code &&
                  !editTitle &&
                  list.length === 0 &&
                  !hasItemDraft
                }
                onExplore={toggleFeaturedLists}
                toggleRef={trendingButtonRef}
                returnFocusRef={addItemRef}
              />
            ))}

          {sorting && (
            <sorting.Sort
              onTour={openTour}
              onExitDemo={demo ? exitDemo : undefined}
              title={title}
              ogList={list}
              onBack={() => setSorting(undefined)}
              shareLabel={shareLabel}
              sharePending={sharePending}
              resume={sorting.resume}
            />
          )}
        </main>

        <FeaturedLists
          data={featured.data}
          isFetching={featured.isFetching}
          onRefresh={() => {
            void featured.refetch({ cancelRefetch: false });
          }}
          open={open}
          toggleOpen={toggleFeaturedLists}
          selectedList={selectedList}
          setSelectedList={setSelectedList}
          updateList={selectFeaturedList}
          prefetchList={prefetchFeaturedList}
          loadList={loadFeaturedList}
          replaces={shareLabel ? 0 : list.length}
        />
      </div>
    </>
  );
}
