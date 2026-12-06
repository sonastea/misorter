import { getCache } from "@/utils/cache";

/**
 * Stores an authoritative value (read from the D1 primary) in KV, stamped
 * with `refreshedAt` metadata so you can tell a refresh-written entry from one
 * filled by a request on a cache miss (Workers KV → the key → Metadata).
 */
export const storeRefreshed = (
  key: string,
  value: unknown,
  ttlSeconds: number,
  now = Date.now()
) => getCache().set(key, value, ttlSeconds, { refreshedAt: now });
