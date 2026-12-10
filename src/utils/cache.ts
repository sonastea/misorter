import { getBinding } from "@/utils/bindings";
import type { RefreshSource } from "@/utils/refresh-source";

/** KV metadata stamped on authoritative writes (src/utils/cache-refresh.ts). */
export type CacheMetadata = { refreshedAt: number; source?: RefreshSource };

/**
 * Thin wrapper over the Workers KV `CACHE` binding (replaces Upstash Redis).
 *
 * KV is eventually consistent: a write or delete is visible immediately in
 * the location that made it and propagates to other locations within about
 * 60 seconds. Values are JSON encoded.
 */
export type Cache = {
  get: (key: string) => Promise<unknown>;
  /** A value with the metadata it was stored with (unvalidated JSON). */
  getWithMetadata: (
    key: string
  ) => Promise<{ value: unknown; metadata: unknown }>;
  /** KV rejects TTLs below 60 seconds. */
  set: (
    key: string,
    value: unknown,
    ttlSeconds: number,
    metadata?: CacheMetadata
  ) => Promise<void>;
  /** One KV delete per key, in parallel (KV has no multi-key delete). */
  del: (...keys: string[]) => Promise<void>;
};

const MIN_KV_TTL = 60;

let cache: Cache | null = null;
let cacheBinding: unknown;

export const getCache = (): Cache => {
  const kv = getBinding("CACHE");

  if (!cache || cacheBinding !== kv) {
    cacheBinding = kv;
    cache = {
      get: (key) => kv.get(key, "json"),
      getWithMetadata: async (key) => {
        const { value, metadata } = await kv.getWithMetadata(key, "json");
        return { value, metadata };
      },
      set: (key, value, ttlSeconds, metadata) =>
        kv.put(key, JSON.stringify(value), {
          expirationTtl: Math.max(MIN_KV_TTL, ttlSeconds),
          ...(metadata && { metadata }),
        }),
      del: async (...keys) => {
        await Promise.all(keys.map((key) => kv.delete(key)));
      },
    };
  }

  return cache;
};
