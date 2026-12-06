import {
  FEATURED_CANDIDATES_KEY,
  queryFeaturedCandidates,
} from "@/backend/router/listing";
import {
  NOTICE_SCHEDULE_KEY,
  queryNoticeSchedule,
} from "@/backend/router/notice";
import { getDb } from "@/db/client";
import { getCache } from "@/utils/cache";

/**
 * Cron-driven refresh of the KV entries the homepage reads, so visitors are
 * answered from KV and never wait on the D1 primary for them. The request
 * paths still fall back to D1 on a miss, so a stopped cron only costs speed.
 *
 * Writes are skipped while the stored value is unchanged and recent, keeping
 * KV writes near one per key every REWRITE_AFTER_MS.
 */
const REFRESHED_TTL = 30 * 60; // seconds; outlives a few missed runs
const REWRITE_AFTER_MS = 10 * 60 * 1000;
// The candidate ranking scans recent visits, so it runs less often than the
// cron (every minute) that keeps notices as fresh as the banner's polling.
const CANDIDATES_EVERY_MINUTES = 5;

const refreshKey = async (key: string, value: unknown, now: number) => {
  const cache = getCache();
  const current = await cache.getWithMetadata(key);
  const recent =
    current.metadata != null &&
    now - current.metadata.refreshedAt < REWRITE_AFTER_MS;
  if (recent && JSON.stringify(current.value) === JSON.stringify(value)) {
    return;
  }
  await cache.set(key, value, REFRESHED_TTL, { refreshedAt: now });
};

export const refreshEdgeCaches = async (scheduledTime: number) => {
  const db = getDb();
  const minute = Math.floor(scheduledTime / 60_000);
  const tasks: Promise<void>[] = [
    queryNoticeSchedule(db, new Date(scheduledTime)).then((schedule) =>
      refreshKey(NOTICE_SCHEDULE_KEY, schedule, scheduledTime)
    ),
  ];
  if (minute % CANDIDATES_EVERY_MINUTES === 0) {
    tasks.push(
      queryFeaturedCandidates(db).then((candidates) =>
        refreshKey(FEATURED_CANDIDATES_KEY, candidates, scheduledTime)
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
