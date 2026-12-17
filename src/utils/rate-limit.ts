import { type DbClient, getDb } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { lt, sql } from "drizzle-orm";
import * as v from "valibot";
import { ipv6Network } from "@/utils/ip";

export type RateLimitOptions = {
  /** Maximum requests allowed per window. */
  limit: number;
  windowSeconds: number;
  prefix: string;
};

/** Trust only Cloudflare's address. IPv6 privacy addresses share a /64. */
export const getRequestIp = (request: Request) => {
  const ip = request.headers.get("cf-connecting-ip")?.trim() ?? "";
  return v.is(v.pipe(v.string(), v.ipv4()), ip) ? ip : ipv6Network(ip, 64);
};

export async function pruneRateLimits(now: number) {
  await getDb()
    .delete(rateLimits)
    .where(lt(rateLimits.windowStart, now - 86_400_000));
}

/**
 * Fixed-window rate limiter stored in D1 (replaces @upstash/ratelimit).
 *
 * One upsert both starts a new window and counts the request, and D1
 * serializes writes on its primary, so concurrent requests can't both slip
 * under the limit. KV is unsuitable here because its writes are eventually
 * consistent across locations.
 *
 * - Windows only move forward: a request stamped with an older window (an
 *   isolate whose clock is behind) counts toward the current one instead of
 *   resetting it.
 * - A denied request writes nothing: once a window is full, the upsert's
 *   WHERE skips the update, so no row is returned and the request is denied.
 */
export const createRateLimit = ({
  limit,
  windowSeconds,
  prefix,
}: RateLimitOptions) => {
  const windowMs = windowSeconds * 1000;
  const key = (identifier: string) => `${prefix}:${identifier}`;

  /**
   * The counting upsert, to run alone (`limit`) or first in a batch. It
   * returns one row when the request is admitted and none when it is
   * denied, so `changes() = 1` in a later statement of the same batch means
   * "admitted".
   */
  const consume = (db: DbClient, identifier: string, now = Date.now()) =>
    db
      .insert(rateLimits)
      .values({
        key: key(identifier),
        windowStart: Math.floor(now / windowMs) * windowMs,
        count: 1,
      })
      .onConflictDoUpdate({
        target: rateLimits.key,
        set: {
          // Both assignments read the row's pre-update values.
          count: sql`CASE WHEN excluded."windowStart" > ${rateLimits.windowStart} THEN 1 ELSE ${rateLimits.count} + 1 END`,
          windowStart: sql`max(${rateLimits.windowStart}, excluded."windowStart")`,
        },
        setWhere: sql`excluded."windowStart" > ${rateLimits.windowStart} OR ${rateLimits.count} < ${limit}`,
      })
      .returning({ count: rateLimits.count });

  return {
    key,
    consume,
    /** Counts one request for `identifier`; one D1 call. */
    limit: async (identifier: string): Promise<{ success: boolean }> => {
      const [row] = await consume(getDb(), identifier);
      return { success: row !== undefined && row.count <= limit };
    },
  };
};
