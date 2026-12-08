import { getDb } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { sql } from "drizzle-orm";

export type RateLimitOptions = {
  /** Maximum requests allowed per window. */
  limit: number;
  windowSeconds: number;
  prefix: string;
};

/** Client IP used as the rate-limit identifier ("unknown" when absent). */
export const getRequestIp = (request: Request) =>
  request.headers.get("cf-connecting-ip")?.trim() ||
  request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
  "unknown";

/**
 * Fixed-window rate limiter stored in D1 (replaces @upstash/ratelimit).
 *
 * One upsert both resets an expired window and increments the counter, and
 * D1 serializes writes on its primary, so concurrent requests can't both
 * slip under the limit. KV is unsuitable here because its writes are
 * eventually consistent across locations.
 */
export const createRateLimit = ({
  limit,
  windowSeconds,
  prefix,
}: RateLimitOptions) => ({
  limit: async (identifier: string): Promise<{ success: boolean }> => {
    const windowMs = windowSeconds * 1000;
    const windowStart = Math.floor(Date.now() / windowMs) * windowMs;

    const [row] = await getDb()
      .insert(rateLimits)
      .values({ key: `${prefix}:${identifier}`, windowStart, count: 1 })
      .onConflictDoUpdate({
        target: rateLimits.key,
        set: {
          // Both assignments read the row's pre-update values.
          count: sql`CASE WHEN "windowStart" = excluded."windowStart" THEN "count" + 1 ELSE 1 END`,
          windowStart: sql`excluded."windowStart"`,
        },
      })
      .returning({ count: rateLimits.count });

    return { success: (row?.count ?? 1) <= limit };
  },
});
