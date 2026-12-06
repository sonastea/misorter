import {
  FEATURED_CANDIDATES_KEY,
  queryFeaturedCandidates,
} from "@/backend/router/listing";
import { refreshNoticeSchedule } from "@/backend/router/notice";
import { getDb } from "@/db/client";
import { refreshCacheKey } from "@/utils/cache-refresh";

/**
 * Cron-driven refresh of the KV entries the homepage reads, so visitors are
 * answered from KV and never wait on the D1 primary for them. The request
 * paths still fall back to D1 on a miss, so a stopped cron only costs speed.
 */
// The candidate ranking scans recent visits, so it runs less often than the
// cron (every minute) that keeps notices as fresh as the banner's polling.
const CANDIDATES_EVERY_MINUTES = 5;

export const refreshEdgeCaches = async (scheduledTime: number) => {
  const db = getDb();
  const minute = Math.floor(scheduledTime / 60_000);
  const tasks: Promise<void>[] = [refreshNoticeSchedule(db, scheduledTime)];
  if (minute % CANDIDATES_EVERY_MINUTES === 0) {
    tasks.push(
      queryFeaturedCandidates(db).then((candidates) =>
        refreshCacheKey(FEATURED_CANDIDATES_KEY, candidates, scheduledTime)
      )
    );
  }

  const results = await Promise.allSettled(tasks);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("Scheduled cache refresh failed:", result.reason);
    }
  }
};
