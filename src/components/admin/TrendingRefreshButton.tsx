import { Button } from "@headlessui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/utils/notify";
import { trpc } from "@/utils/trpc";

/**
 * Re-ranks the homepage's trending pool now, with a fresh random mix of
 * unvisited lists filling it out (the cron does the same every 6 hours).
 */
const TrendingRefreshButton = () => {
  const queryClient = useQueryClient();
  const refresh = useMutation(
    trpc.listing.refreshFeatured.mutationOptions({
      onSuccess: ({ poolSize, top }) => {
        toast.success(
          poolSize === 0
            ? "Trending refreshed. There are no lists yet."
            : `Trending refreshed: ${poolSize} lists, led by “${top}”. Other regions update within a minute.`
        );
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
    <Button
      type="button"
      className="adminDashboard-noticeButton"
      disabled={refresh.isPending}
      aria-busy={refresh.isPending}
      onClick={() => refresh.mutate()}
      title="Re-rank the homepage's trending lists now"
    >
      {refresh.isPending ? "Refreshing..." : "Refresh trending"}
    </Button>
  );
};

export default TrendingRefreshButton;
