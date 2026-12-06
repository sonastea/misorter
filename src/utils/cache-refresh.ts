import { getCache } from "@/utils/cache";

/** Outlives a few missed cron runs; the cron rewrites well before expiry. */
export const REFRESHED_TTL = 30 * 60; // seconds
const REWRITE_AFTER_MS = 10 * 60 * 1000;

/**
 * Stores an authoritative value (read from the D1 primary) in KV. Writes are
 * skipped while the stored value is unchanged and recent, keeping KV writes
 * near one per key every REWRITE_AFTER_MS.
 */
export const refreshCacheKey = async (
  key: string,
  value: unknown,
  now = Date.now()
) => {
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
