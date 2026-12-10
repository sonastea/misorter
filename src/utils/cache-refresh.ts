import { getCache } from "@/utils/cache";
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
