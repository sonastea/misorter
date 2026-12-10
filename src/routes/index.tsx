import { List } from "@router/listing";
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
import ListItemsSkeletonLoader from "@/components/ListItemsSkeletonLoader";
import ListTitle from "@/components/ListTitle";
import ListTitleEdit from "@/components/ListTitleEdit";
import UsageTips, {
  rememberUsageTipsDismissal,
  usageTipsWereDismissed,
} from "@/components/UsageTips";
import TrendingTip from "@/components/TrendingTip";
import Setup from "@/components/Setup";
import type { loadSort } from "@/utils/feature-loaders";
import FeaturedLists from "@/components/FeaturedLists";
import FeaturedListsToggle from "@/components/FeaturedListsToggle";
import NoticeBanner from "@/components/NoticeBanner";
import SupportForm from "@/components/SupportForm";
import { trpc, queryClient } from "@utils/trpc";
import ThemeToggle from "@/components/ThemeToggle";
import {
  combineDrafts,
  importedItems,
  type ImportMode,
} from "@/utils/list-transfer/draft";
import { type ListDraft } from "@/utils/list-transfer/schema";

export type ListItem = {
  id: string;
  value: string;
};

type ShareRequest = {
  list: ListItem[];
  title: string;
  sourceLabel?: string;
};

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

  const [editTitle, setEditTitle] = useState<boolean>(false);
  const [title, setTitle] = useState<string>("misorter");
  const [oldTitle, setOldTitle] = useState<string>();
  const [list, setList] = useState<ListItem[]>([]);
  // Keep the draft across Setup remounts without rendering Home on each key.
  const itemDraftRef = useRef("");
  const [hasItemDraft, setHasItemDraft] = useState(false);
  const getItemDraft = useCallback(() => itemDraftRef.current, []);
  const onItemDraftChange = useCallback((value: string) => {
    const wasEmpty = itemDraftRef.current.length === 0;
    itemDraftRef.current = value;
    if (wasEmpty !== (value.length === 0)) setHasItemDraft(value.length > 0);
  }, []);
  const [startSort, setStartSort] = useState<boolean>(false);
  const [resumeSort, setResumeSort] = useState(false);
  const [sortModule, setSortModule] =
    useState<Awaited<ReturnType<typeof loadSort>>>();
  const Sort = sortModule?.default;
  const [getListOnce, setGetListOnce] = useState<boolean>(false);
  const [initialListSize, setInitialListSize] = useState<number>(-1);
  const [currentListData, setCurrentListData] = useState<Partial<List>>({});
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
  const trendingButtonRef = useRef<HTMLButtonElement>(null);
  const [tipsDismissed, setTipsDismissed] = useState(usageTipsWereDismissed);
  const [tipsReady, setTipsReady] = useState(false);
  // Only one automatic introduction per visit. Trending discovery can wait
  // until the next visit after the general tips have been dismissed.
  const [allowFeaturedDiscovery] = useState(tipsDismissed);
  const dismissUsageTips = useCallback(() => {
    rememberUsageTipsDismissal();
    setTipsDismissed(true);
  }, []);
  // Tracks which server label we've already applied to local state.
  // State (not a ref) so `enabled` below re-evaluates reactively.
  // Prevents refetch + re-apply when the data is already in hand
  // (e.g. just picked from featured lists).
  const [appliedLabel, setAppliedLabel] = useState<string | null>(null);

  // Featured Lists
  const [selectedList, setSelectedList] = useState<string>("");
  // The dialog opens once the user asked for it and the data is in hand.
  const [featuredRequested, setFeaturedRequested] = useState(false);
  const featured = useQuery({
    ...trpc.listing.getFeatured.queryOptions(),
    refetchOnMount: false,
    refetchInterval: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const featuredReady = featured.data !== undefined;
  const open = featuredRequested && featuredReady;

  const { data, isFetching, isError, refetch } = useQuery({
    ...trpc.listing.get.queryOptions({ label: listLabel ?? "" }),
    refetchOnMount: false,
    refetchInterval: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    enabled: !!listLabel,
  });

  const createVisit = useMutation(trpc.listing.createVisit.mutationOptions());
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
  const shareLabel =
    getListOnce &&
    initialListSize === list.length &&
    title === currentListData.title
      ? currentListData.label
      : undefined;
  // An edited draft that opening a trending list would overwrite. An
  // unchanged shared list can be reopened from its link, so it isn't at risk.
  const unsavedItems =
    getListOnce &&
    initialListSize === list.length &&
    title === currentListData.title
      ? 0
      : list.length;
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
    setSortModule(module);
    setResumeSort(resume);
    setStartSort(true);
    if (shareLabel || activeShareRequestRef.current) return;

    const request = { list, title, sourceLabel: listLabel };
    activeShareRequestRef.current = request;
    setShareRequest(request);
    createList.mutate(draft, {
      onSuccess: (created) => {
        if (activeShareRequestRef.current !== request) return;
        activeShareRequestRef.current = null;
        setShareRequest(null);
        queryClient.setQueryData(
          trpc.listing.get.queryOptions({ label: created.label }).queryKey,
          created
        );
        // Adopt metadata without replacing list identity or restarting Sort.
        // Block the previous URL's data until navigation commits the new label.
        detachedLabelRef.current = listLabel;
        setAppliedLabel(created.label);
        setCurrentListData(created);
        setInitialListSize(list.length);
        setGetListOnce(true);
        void navigate({
          to: "/",
          search: (previous) => ({ ...previous, list: created.label }),
        });
        createVisit.mutate({ label: created.label, source: "NEW" });
        toast.success("Successfully created link to list.");
      },
      onError: () => {
        if (activeShareRequestRef.current !== request) return;
        activeShareRequestRef.current = null;
        setShareRequest(null);
        toast.error("Unable to create link to list. You can keep sorting.");
      },
    });
  };

  const canShowUsageTips =
    !tipsDismissed &&
    !listLabel &&
    !currentListData.label &&
    !code &&
    !startSort &&
    !isFetching &&
    !editTitle &&
    !open &&
    list.length === 0 &&
    !hasItemDraft;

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

  // Single batched state update for a server-loaded list.
  // Replaces the old setList([]) + N× setList(prev => [...prev]) loop.
  // Also seeds the `listing.get` query cache synchronously, so the
  // subsequent navigate to ?list=<label> is a cache hit — no network fetch.
  // (Seeding is sync, unlike setState, so there's no race with navigate.)
  const applyServerList = useCallback(
    (serverData: List, source: "URL" | "FEATURED") => {
      const cacheValue: List = {
        label: serverData.label,
        title: serverData.title,
        items: serverData.items.map((item) => ({ value: item.value })),
      };
      queryClient.setQueryData(
        trpc.listing.get.queryOptions({ label: serverData.label }).queryKey,
        cacheValue
      );
      setCurrentListData(serverData);
      setList(
        serverData.items.map((item) => ({
          id: crypto.randomUUID(),
          value: item.value,
        }))
      );
      setTitle(serverData.title);
      setOldTitle(serverData.title);
      setInitialListSize(serverData.items.length);
      setGetListOnce(true);
      setAppliedLabel(serverData.label);
      createVisit.mutate({ label: serverData.label, source });
    },
    [createVisit]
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
    combined?: ListDraft
  ) => {
    // The dialog validated the combined draft; don't validate 1,000 items again.
    const result = combined
      ? { success: true as const, draft: combined }
      : combineDrafts(
          { title, items: list.map(({ value }) => ({ value })) },
          imported,
          mode
        );
    if (!result.success) return;
    // Block the old response immediately, before the router commits its search update.
    detachedLabelRef.current = listLabel;
    const nextList = importedItems(list, imported, mode);
    setList(nextList);
    setValidatedDraft({ title: result.draft.title, list: nextList });
    setTitle(result.draft.title);
    setOldTitle(result.draft.title);
    onItemDraftChange("");
    setEditTitle(false);
    setStartSort(false);
    setGetListOnce(false);
    setInitialListSize(-1);
    setCurrentListData({});
    setAppliedLabel(null);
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
    if (appliedLabel === data.label) return;
    // Intentional editable-copy sync: server data -> local list state, once per label.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    applyServerList(data as List, "URL");
  }, [data, listLabel, appliedLabel, applyServerList]);

  return (
    <>
      <NoticeBanner />
      <ThemeToggle />
      <SupportForm />
      <div className="home-container">
        <main className="home-main">
          {editTitle ? (
            <ListTitleEdit
              title={title}
              setTitle={setTitle}
              oldTitle={oldTitle}
              setOldTitle={setOldTitle}
              setEditTitle={setEditTitle}
            />
          ) : (
            <ListTitle
              title={title}
              setEditTitle={(val) => {
                if (val) {
                  setOldTitle(title);
                  focusTitleRef.current = true;
                }
                setEditTitle(val);
              }}
              focusRef={focusTitleRef}
              containerRef={titleRegionRef}
              showTips={canShowUsageTips && tipsReady}
              onDismissTips={dismissUsageTips}
            />
          )}

          {listLabel && !startSort && !isFetching && (
            <FeatureLoadStatus
              name="shared list"
              loading={false}
              error={isError}
              onRetry={() => void refetch()}
              onCancel={cancelSharedList}
            />
          )}
          {listLabel && data === null && !isFetching && (
            <p className="home-inputErrorMessage" role="alert">
              This list is no longer available. Start a new one below.
            </p>
          )}
          {isFetching && (
            <ListItemsSkeletonLoader
              status={
                <FeatureLoadStatus
                  name="shared list"
                  loading
                  error={false}
                  onRetry={() => void refetch()}
                  onCancel={cancelSharedList}
                />
              }
            />
          )}

          {!isFetching && !startSort && (
            <Setup
              onStartSort={startSorting}
              onImport={applyImportedList}
              {...{
                title,
                initialListSize,
                list,
                setList,
                getListOnce,
                setGetListOnce,
                getItemDraft,
                onItemDraftChange,
                setEditTitle,
                validatedDraft,
                addItemRef,
              }}
            />
          )}
          {!isFetching &&
            !startSort &&
            (canShowUsageTips && tipsReady ? (
              <UsageTips
                onDismiss={dismissUsageTips}
                returnFocusRef={addItemRef}
                panelRef={tipsRef}
              />
            ) : (
              <TrendingTip
                show={
                  allowFeaturedDiscovery &&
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

          {startSort && Sort && (
            <Sort
              title={title}
              ogList={list}
              setStartSort={setStartSort}
              shareLabel={shareLabel}
              sharePending={sharePending}
              resume={resumeSort}
            />
          )}
        </main>

        <FeaturedListsToggle
          toggleFeaturedLists={toggleFeaturedLists}
          open={open}
          loading={featuredRequested && featured.isFetching && !featuredReady}
          failed={featuredRequested && featured.isError && !featuredReady}
          buttonRef={trendingButtonRef}
        />

        <FeaturedLists
          data={featured.data}
          isLoading={featured.isLoading}
          isFetching={featured.isFetching}
          onRefresh={() => {
            void featured.refetch({ cancelRefetch: false });
          }}
          open={open}
          toggleOpen={toggleFeaturedLists}
          selectedList={selectedList}
          setSelectedList={setSelectedList}
          title="Trending Lists"
          updateList={selectFeaturedList}
          prefetchList={prefetchFeaturedList}
          loadList={loadFeaturedList}
          replaces={unsavedItems}
        />
      </div>
    </>
  );
}
