import {
  queryFeaturedCandidates,
  storeFeaturedCandidates,
} from "@/backend/router/listing";
import { getDb } from "@/db/client";
import { reportFailure } from "@/backend/signoz";

/**
 * Cron-driven re-ranking of the featured-list pool (every 6 hours, see
 * `triggers` in wrangler.jsonc), so homepage visitors read it from KV and
 * never wait on the ranking query. The pool holds each list's preview, so a
 * warm `getFeatured` is this one KV read. The request path still re-ranks on a miss
 * (for example right after a list is deleted), so a stopped cron only costs
 * speed. Like every pool write, the stored pool is checked against the
 * primary afterwards, so a list deleted mid-run isn't brought back.
 *
 * Notices are not refreshed here: the admin form writes them to KV on every
 * change, and requests fill the cache on a miss.
 */
export const refreshEdgeCaches = async (scheduledTime: number) => {
  try {
    const candidates = await queryFeaturedCandidates(getDb(), scheduledTime);
    await storeFeaturedCandidates(candidates, scheduledTime, "scheduled");
  } catch (e) {
    console.error("Scheduled cache refresh failed:", e);
    await reportFailure("storage.error", "featured.scheduled");
    throw e;
  }

  // Only the scheduled refresh counts. Keep monitoring failures separate
  // from D1/KV failures and never log the URL (it contains the push token).
  const url = process.env.UPTIME_KUMA_CRON_URL;
  if (!url) return;
  try {
    if (new URL(url).protocol !== "https:") throw new Error();
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    const result: { ok?: boolean } = await response.json();
    if (response.ok && result?.ok === true) return;
  } catch {
    // Network errors can include the secret URL.
  }
  console.warn("Uptime Kuma did not confirm the featured refresh heartbeat");
};
