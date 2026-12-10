import { Button } from "@headlessui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FeaturedStatus } from "@router/listing";
import { featuredStatusQuery } from "@/utils/admin-queries";
import type { RefreshSource } from "@/utils/refresh-source";
import { toast } from "@/utils/notify";
import { formatTimeAgo } from "@/utils/time-ago";
import { trpc } from "@/utils/trpc";

const sourceLabels: Record<RefreshSource, string> = {
  scheduled: "auto",
  admin: "manual",
  request: "after a change",
};

const sourceDescriptions: Record<RefreshSource, string> = {
  scheduled: "by the 6-hour schedule",
  admin: "from this dashboard",
  request: "by a visit after a list was deleted or the cache expired",
};

/** Re-reads the status each minute, so the age stays current and cron runs show up. */
const STATUS_REFETCH_MS = 60_000;

const Status = ({
  status,
  isError,
}: {
  status: FeaturedStatus | undefined;
  isError: boolean;
}) => {
  if (isError) return <>Status unavailable</>;
  if (!status) return <>Checking…</>;
  if (!status.cached) {
    return (
      <span title="No trending pool is cached. The next homepage visit ranks one.">
        Not cached
      </span>
    );
  }
  if (status.refreshedAt === null) {
    return (
      <span title="This pool was cached before refresh times were recorded.">
        Refreshed: unknown
      </span>
    );
  }
  const at = new Date(status.refreshedAt);
  const how = status.source ? sourceDescriptions[status.source] : null;
  return (
    <span
      title={`Refreshed ${at.toLocaleString()}${how ? ` ${how}` : ""}. ${status.poolSize} lists in the pool${status.top ? `, led by “${status.top}”` : ""}.`}
    >
      Refreshed <time dateTime={at.toISOString()}>{formatTimeAgo(at)}</time>
      {status.source ? ` · ${sourceLabels[status.source]}` : null}
    </span>
  );
};

/**
 * Re-ranks the homepage's trending pool now, with a fresh random mix of
 * unvisited lists filling it out (the cron does the same every 6 hours), and
 * shows when the pool was last rebuilt by any path.
 */
const TrendingRefreshButton = () => {
  const queryClient = useQueryClient();
  // Prefetched with the dashboard's first request (see its route).
  const status = useQuery({
    ...featuredStatusQuery(),
    refetchInterval: STATUS_REFETCH_MS,
  });
  const refresh = useMutation(
    trpc.listing.refreshFeatured.mutationOptions({
      onSuccess: ({ poolSize, top }) => {
        toast.success(
          poolSize === 0
            ? "Trending refreshed. There are no lists yet."
            : `Trending refreshed: ${poolSize} lists, led by “${top}”. Other regions update within a minute.`
        );
        void queryClient.invalidateQueries({
          queryKey: trpc.listing.featuredStatus.queryKey(),
        });
        void queryClient.invalidateQueries({
          queryKey: trpc.activity.getRecent.queryKey(),
        });
      },
      onError: (error) => {
        toast.error(error.message || "Couldn’t refresh trending lists.");
      },
    })
  );

  return (
    <div className="adminDashboard-trending">
      <Button
        type="button"
        className="adminDashboard-noticeButton"
        disabled={refresh.isPending}
        aria-busy={refresh.isPending}
        aria-describedby="adminDashboard-trendingStatus"
        onClick={() => refresh.mutate()}
        title="Re-rank the homepage's trending lists now"
      >
        {refresh.isPending ? "Refreshing..." : "Refresh trending"}
      </Button>
      <span
        id="adminDashboard-trendingStatus"
        className="adminDashboard-trendingStatus"
        aria-live="polite"
      >
        <Status status={status.data} isError={status.isError} />
      </span>
    </div>
  );
};

export default TrendingRefreshButton;
