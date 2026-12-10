import { trpc } from "@/utils/trpc";

export type QuickFilter = "all" | "has-items" | "empty" | "visited";

export const DASHBOARD_PAGE_SIZE = 50;

/**
 * Query options shared by the dashboard route's prefetch and the components
 * that read them, so both produce the same cache keys.
 */
export const dashboardListingsQuery = (
  page: number,
  search: string | undefined,
  filter: QuickFilter | undefined
) =>
  trpc.listing.getAllPaginated.queryOptions({
    limit: DASHBOARD_PAGE_SIZE,
    offset: page * DASHBOARD_PAGE_SIZE,
    query: search || undefined,
    filter: !filter || filter === "all" ? undefined : filter,
  });

export const recentActivityQuery = () =>
  trpc.activity.getRecent.queryOptions({ limit: 10 });

/** When the trending pool was last rebuilt (TrendingRefreshButton). */
export const featuredStatusQuery = () =>
  trpc.listing.featuredStatus.queryOptions();
