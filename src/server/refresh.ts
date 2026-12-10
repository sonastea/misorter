import {
  FEATURED_CANDIDATES_KEY,
  FEATURED_CANDIDATES_TTL,
  queryFeaturedCandidates,
} from "@/backend/router/listing";
import { getDb } from "@/db/client";
import { storeRefreshed } from "@/utils/cache-refresh";

/**
 * Cron-driven re-ranking of the featured-list pool (every 6 hours, see
 * `triggers` in wrangler.jsonc), so homepage visitors read it from KV and
 * never wait on the ranking query. The pool holds each list's preview, so a
 * warm `getFeatured` is this one KV read. The request path still re-ranks on a miss
 * (for example right after a list is deleted), so a stopped cron only costs
 * speed.
 *
 * Notices are not refreshed here: the admin form writes them to KV on every
 * change, and requests fill the cache on a miss.
 */
export const refreshEdgeCaches = async (scheduledTime: number) => {
  try {
    const candidates = await queryFeaturedCandidates(getDb(), scheduledTime);
    await storeRefreshed(
      FEATURED_CANDIDATES_KEY,
      candidates,
      FEATURED_CANDIDATES_TTL,
      scheduledTime,
      "scheduled"
    );
  } catch (e) {
    console.error("Scheduled cache refresh failed:", e);
  }
};
