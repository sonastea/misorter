import { getCache } from "@/utils/cache";
import { delay } from "@/utils/delay";
import type { RefreshSource } from "@/utils/refresh-source";

/**
 * Stores an authoritative value (read from the D1 primary) in KV, stamped
 * with `refreshedAt` metadata (Workers KV → the key → Metadata). Where more
 * than one path rebuilds an entry (the featured pool: cron, admin, request
 * miss), `source` records which one did; entries without metadata were
 * filled by a request that doesn't stamp.
 */
export const storeRefreshed = (
  key: string,
  value: unknown,
  ttlSeconds: number,
  now = Date.now(),
  source?: RefreshSource
) =>
  getCache().set(key, value, ttlSeconds, {
    refreshedAt: now,
    ...(source && { source }),
  });

// KV accepts one write per second to a key: a delete right after a put to
// the same key can be rejected (429), so it waits this long first.
const KV_SAME_KEY_WRITE_GAP_MS = 1_100;

/**
 * Drops an entry this request has just written, once its value turned out to
 * be stale (a change committed on the primary while it was being stored).
 * The next read refills it from the primary. Retries once; throws if both
 * attempts fail.
 */
export const dropStaleWrite = async (key: string) => {
  for (let attempt = 1; ; attempt++) {
    await delay(KV_SAME_KEY_WRITE_GAP_MS);
    try {
      await getCache().del(key);
      return;
    } catch (e) {
      if (attempt === 2) throw e;
    }
  }
};
