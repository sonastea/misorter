import { publicProcedure, protectedProcedure, router } from "@/backend/trpc";
import { getDb } from "@/db/client";
import { activityLogs, items, listings, visits } from "@/db/schema";
import { getRedis } from "@/utils/redis";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, exists, gte, inArray, or, sql } from "drizzle-orm";
import { customAlphabet } from "nanoid";
import * as v from "valibot";
import {
  CreateListSchema,
  ListTitleSchema,
} from "@/utils/list-transfer/schema";

const nanoid = customAlphabet(
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  16
);

const escapeIlikePattern = (value: string): string =>
  value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");

const TOP_K_LISTS = 5;
const CANDIDATE_POOL_SIZE = 40;
const DAYS_AGO = 5;

const RedisExpireTime: number = 7 * (60 * 60 * 24); // expire time in days from seconds

export type List = {
  label: string;
  title: string;
  items: { value: string }[];
  visits?: {
    id: number;
    createdAt: Date;
    listingLabel: string;
    source: string | null;
  }[];
};

type FeaturedCandidate = {
  id: number;
  label: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
};

type FeaturedList = FeaturedCandidate & {
  items: { value: string }[];
  visits: never[];
};

// Colons never occur in list labels, so this cannot collide with a list key.
const FEATURED_CANDIDATES_KEY = "featured:candidates";
const FEATURED_CANDIDATES_TTL = 5 * 60; // seconds

const CachedListSchema = v.object({
  label: v.string(),
  title: v.string(),
  items: v.array(v.object({ value: v.string() })),
});

const CachedCandidatesSchema = v.array(
  v.object({
    id: v.number(),
    label: v.string(),
    title: v.string(),
    createdAt: v.pipe(v.string(), v.isoTimestamp(), v.toDate()),
    updatedAt: v.pipe(v.string(), v.isoTimestamp(), v.toDate()),
  })
);

/** Upstash returns JSON strings already parsed, so accept either encoding. */
const decodeCached = (cached: unknown): unknown => {
  if (typeof cached !== "string") return cached;
  try {
    return JSON.parse(cached);
  } catch {
    return undefined;
  }
};

const parseCachedList = (cached: unknown): List | null => {
  const result = v.safeParse(CachedListSchema, decodeCached(cached));
  return result.success ? result.output : null;
};

const parseCandidates = (cached: unknown): FeaturedCandidate[] | null => {
  if (cached == null) return null;
  const result = v.safeParse(CachedCandidatesSchema, decodeCached(cached));
  return result.success ? result.output : null;
};

/** Uniform random sample of up to `count` elements (partial Fisher-Yates). */
const sample = <T>(source: T[], count: number): T[] => {
  const pool = [...source];
  const n = Math.min(count, pool.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(Math.random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
};

const loadFeaturedCandidates = async (
  db: ReturnType<typeof getDb>,
  ctx: { waitUntil: (promise: Promise<unknown>) => void }
): Promise<FeaturedCandidate[]> => {
  const kDaysAgo = new Date();
  kDaysAgo.setDate(kDaysAgo.getDate() - DAYS_AGO);

  const recentVisits = db
    .select({
      listingLabel: visits.listingLabel,
      visitCount: sql<number>`count(*)::int`.as("visitCount"),
    })
    .from(visits)
    .where(gte(visits.createdAt, kDaysAgo))
    .groupBy(visits.listingLabel)
    .as("recentVisits");

  const visitCount = sql<number>`coalesce(${recentVisits.visitCount}, 0)`;
  const candidates = await db
    .select({
      id: listings.id,
      label: listings.label,
      title: listings.title,
      createdAt: listings.createdAt,
      updatedAt: listings.updatedAt,
    })
    .from(listings)
    .leftJoin(recentVisits, eq(recentVisits.listingLabel, listings.label))
    .orderBy(desc(visitCount))
    .limit(CANDIDATE_POOL_SIZE);

  ctx.waitUntil(
    getRedis()
      .set(FEATURED_CANDIDATES_KEY, JSON.stringify(candidates), {
        ex: FEATURED_CANDIDATES_TTL,
      })
      .catch((e) => {
        console.error("Redis set error on featured candidates:", e);
      })
  );

  return candidates;
};

/** Drop list caches and the featured pool, which may name these lists. */
const invalidateListCaches = (labels: string[], context: string) =>
  getRedis()
    .del(...labels, FEATURED_CANDIDATES_KEY)
    .catch((e) => {
      console.error(`Redis del error on ${context}:`, e);
    });

const VisitSourceSchema = v.picklist(["URL", "FEATURED", "NEW"]);
type VisitSource = v.InferInput<typeof VisitSourceSchema>;

const updateListingVisited = async (listingId: string, source: VisitSource) => {
  const date = new Date();

  try {
    const db = getDb();

    const result = await db.transaction(async (tx) => {
      await tx
        .update(listings)
        .set({ updatedAt: date })
        .where(eq(listings.label, listingId));

      const visitResult = await tx
        .insert(visits)
        .values({ createdAt: date, listingLabel: listingId, source })
        .returning({ id: visits.id });

      return visitResult[0] || { id: -1 };
    });

    return result;
  } catch (e) {
    console.error("Database Error:", e);
    return { id: -1 };
  }
};

export const listingRouter = router({
  get: publicProcedure
    .input(
      v.object({
        label: v.string(),
      })
    )
    .query(async ({ input, ctx }) => {
      const redisClient = getRedis();
      const cachedResult = await redisClient
        .get<unknown>(input.label)
        .catch((e) => {
          console.error("Redis get error:", e);
          return null;
        });

      let list: List | null = null;
      if (cachedResult != null) {
        list = parseCachedList(cachedResult);
        if (!list) {
          console.error("Invalid cached list", input.label, cachedResult);
          ctx.waitUntil(
            redisClient.del(input.label).catch((delError) => {
              console.error("Redis del error:", delError);
            })
          );
        }
      }

      if (!list) {
        const db = getDb();
        const listing = await db.query.listings.findFirst({
          where: {
            label: input.label,
          },
          columns: {
            label: true,
            title: true,
          },
          with: {
            items: {
              columns: { value: true },
              orderBy: { id: "asc" },
            },
          },
        });

        list = listing || null;

        if (listing) {
          ctx.waitUntil(
            redisClient
              .set(input.label, JSON.stringify(list), {
                ex: RedisExpireTime,
              })
              .catch((e) => {
                console.error("Redis set error:", e);
              })
          );
        }
      }

      return list;
    }),
  getFeatured: publicProcedure.query(async ({ ctx }) => {
    const redisClient = getRedis();
    // Lazily opened: a warm cache answers without touching Postgres.
    let db: ReturnType<typeof getDb> | undefined;
    const useDb = () => (db ??= getDb());

    const candidates =
      parseCandidates(
        await redisClient.get<unknown>(FEATURED_CANDIDATES_KEY).catch((e) => {
          console.error("Redis get error on featured candidates:", e);
          return null;
        })
      ) ?? (await loadFeaturedCandidates(useDb(), ctx));

    if (candidates.length === 0) return [];

    // Always show the top list first, then a fresh random pick of the rest.
    const selected = [
      candidates[0],
      ...sample(candidates.slice(1), TOP_K_LISTS - 1),
    ];
    const labels = selected.map(({ label }) => label);

    // Reuse the per-list cache that `get` maintains for the items.
    const cachedLists = await redisClient
      .mget<(string | List | null)[]>(...labels)
      .catch((e) => {
        console.error("Redis mget error on featured lists:", e);
        return labels.map(() => null);
      });
    const listsByLabel = new Map<string, Pick<List, "title" | "items">>();
    cachedLists.forEach((cached, index) => {
      const list = parseCachedList(cached);
      if (list) listsByLabel.set(labels[index], list);
    });

    const missing = labels.filter((label) => !listsByLabel.has(label));
    if (missing.length > 0) {
      const rows = await useDb()
        .select({ value: items.value, listingLabel: items.listingLabel })
        .from(items)
        .where(inArray(items.listingLabel, missing))
        .orderBy(items.id);
      for (const label of missing) {
        const candidate = selected.find((list) => list.label === label)!;
        const list = {
          label,
          title: candidate.title,
          items: rows
            .filter((row) => row.listingLabel === label)
            .map(({ value }) => ({ value })),
        };
        listsByLabel.set(label, list);
        ctx.waitUntil(
          redisClient
            .set(label, JSON.stringify(list), { ex: RedisExpireTime })
            .catch((e) => {
              console.error("Redis set error on featured lists:", e);
            })
        );
      }
    }

    return selected.map((candidate): FeaturedList => ({
      ...candidate,
      title: listsByLabel.get(candidate.label)!.title,
      items: listsByLabel.get(candidate.label)!.items,
      visits: [],
    }));
  }),
  create: publicProcedure
    .input(CreateListSchema)
    .mutation(async ({ input }) => {
      const newLabel = nanoid();

      const db = getDb();
      const result = await db.transaction(async (tx) => {
        // The label is generated up front, so both inserts are pipelined on
        // the transaction's connection in one round trip, in issue order.
        const [[listing], insertedItems] = await Promise.all([
          tx
            .insert(listings)
            .values({
              label: newLabel,
              title: input.title,
            })
            .returning({ label: listings.label, title: listings.title }),
          tx
            .insert(items)
            .values(
              input.items.map((item) => ({
                value: item.value,
                listingLabel: newLabel,
              }))
            )
            .returning({ id: items.id, value: items.value }),
        ]);

        if (!listing || listing.label !== newLabel) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create listing",
          });
        }

        if (insertedItems.length !== input.items.length) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create listing items",
          });
        }

        return {
          ...listing,
          items: insertedItems
            .sort((a, b) => a.id - b.id)
            .map(({ value }) => ({ value })),
        };
      });

      // TODO: axiom log.info("created list", { label: newLabel, title: input.title });

      return result;
    }),
  createVisit: publicProcedure
    .input(
      v.object({
        label: v.string(),
        source: v.optional(VisitSourceSchema, "NEW"),
      })
    )
    .mutation(async ({ input, ctx }) => {
      ctx.waitUntil(
        updateListingVisited(input.label, input.source).catch((e) => {
          console.error("Failed to update visit:", e);
        })
      );

      // TODO: axiom log.info("visited list", {
      //   label: input.label,
      //   visit_source: input.source,
      // });

      // if (!result.id || result.id === -1) {
      //   return { success: false };
      // }

      return { success: true };
    }),
  updateTitle: publicProcedure
    .input(
      v.object({
        label: v.string(),
        title: ListTitleSchema,
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();

      // The update and the items read share one round trip (see db/client.ts).
      // The response takes the title from the input, so it does not depend on
      // the read observing the update.
      const [[updated], listing] = await Promise.all([
        db
          .update(listings)
          .set({ title: input.title })
          .where(eq(listings.label, input.label))
          .returning({ label: listings.label }),
        db.query.listings.findFirst({
          where: {
            label: input.label,
          },
          columns: {
            label: true,
            title: true,
          },
          with: {
            items: {
              columns: { value: true },
              orderBy: { id: "asc" },
            },
          },
        }),
      ]);

      if (!updated || !listing) {
        ctx.waitUntil(invalidateListCaches([input.label], "updateTitle"));
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Listing not found",
        });
      }
      const updatedList = { ...listing, title: input.title };

      // Only the cache refreshes stay in the background. The featured pool
      // carries titles too, so drop it rather than serve the old one.
      ctx.waitUntil(
        Promise.all([
          getRedis()
            .set(input.label, JSON.stringify(updatedList), {
              keepTtl: true,
            })
            .catch((e) => {
              console.error("Redis set error on updateTitle:", e);
            }),
          getRedis()
            .del(FEATURED_CANDIDATES_KEY)
            .catch((e) => {
              console.error("Redis del error on updateTitle:", e);
            }),
        ]).then(() => {})
      );

      // TODO: axiom log.info("update list title", { label: input.label, title: input.title });

      return updatedList;
    }),
  getAllPaginated: protectedProcedure
    .input(
      v.object({
        limit: v.optional(
          v.pipe(v.number(), v.minValue(1), v.maxValue(100)),
          10
        ),
        offset: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
        query: v.optional(v.pipe(v.string(), v.trim())),
      })
    )
    .query(async ({ input }) => {
      const db = getDb();
      const searchQuery = input.query?.trim() || undefined;

      const whereClause = searchQuery
        ? (() => {
            const pattern = `%${escapeIlikePattern(searchQuery)}%`;
            return or(
              sql`${listings.label} ILIKE ${pattern} ESCAPE '\\'`,
              sql`${listings.title} ILIKE ${pattern} ESCAPE '\\'`,
              exists(
                db
                  .select()
                  .from(items)
                  .where(
                    and(
                      eq(items.listingLabel, listings.label),
                      sql`${items.value} ILIKE ${pattern} ESCAPE '\\'`
                    )
                  )
              )
            );
          })()
        : undefined;

      const [listingsResult, totalCountResult] = await Promise.all([
        db
          .select({
            id: listings.id,
            label: listings.label,
            title: listings.title,
            createdAt: listings.createdAt,
            updatedAt: listings.updatedAt,
          })
          .from(listings)
          .where(whereClause)
          .orderBy(desc(listings.createdAt))
          .limit(input.limit)
          .offset(input.offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(listings)
          .where(whereClause)
          .then((result) => result[0]?.count ?? 0),
      ]);

      const listingLabels = listingsResult.map((l) => l.label);

      const [allItems, visitCounts] = listingLabels.length
        ? await Promise.all([
            db
              .select({
                id: items.id,
                value: items.value,
                listingLabel: items.listingLabel,
              })
              .from(items)
              .where(inArray(items.listingLabel, listingLabels))
              .orderBy(items.id),
            db
              .select({
                listingLabel: visits.listingLabel,
                count: sql<number>`count(*)::int`,
              })
              .from(visits)
              .where(inArray(visits.listingLabel, listingLabels))
              .groupBy(visits.listingLabel),
          ])
        : [[], []];

      const itemsByLabel = allItems.reduce(
        (acc, item) => {
          if (!acc[item.listingLabel]) acc[item.listingLabel] = [];
          acc[item.listingLabel].push({ id: item.id, value: item.value });
          return acc;
        },
        {} as Record<string, { id: number; value: string }[]>
      );

      const visitsByLabel = visitCounts.reduce(
        (acc, visitCount) => {
          acc[visitCount.listingLabel] = visitCount.count;
          return acc;
        },
        {} as Record<string, number>
      );

      return {
        listings: listingsResult.map((listing) => ({
          ...listing,
          items: itemsByLabel[listing.label] || [],
          itemCount: itemsByLabel[listing.label]?.length || 0,
          visitCount: visitsByLabel[listing.label] || 0,
        })),
        totalCount: totalCountResult,
      };
    }),
  delete: protectedProcedure
    .input(
      v.object({
        label: v.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();

      const [deleted] = await db
        .delete(listings)
        .where(eq(listings.label, input.label))
        .returning({ label: listings.label });

      ctx.waitUntil(invalidateListCaches([input.label], "listing delete"));

      if (!deleted) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Listing not found",
        });
      }

      ctx.waitUntil(
        db
          .insert(activityLogs)
          .values({
            action: "listing_delete",
            targetLabel: input.label,
            targetCount: 1,
            details: `Deleted listing ${input.label}`,
          })
          .then(() => {})
          .catch((e) => {
            console.error("Failed to log activity:", e);
          })
      );

      return { success: true, label: input.label };
    }),
  deleteMany: protectedProcedure
    .input(
      v.object({
        labels: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(100)),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();

      const existingListings = await db
        .delete(listings)
        .where(inArray(listings.label, input.labels))
        .returning({ label: listings.label });

      const existingLabels = new Set(existingListings.map((l) => l.label));
      const notFoundLabels = input.labels.filter((l) => !existingLabels.has(l));

      // One multi-key DEL instead of one request per label.
      ctx.waitUntil(invalidateListCaches(input.labels, "bulk listing delete"));

      if (existingListings.length === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No listings found to delete",
        });
      }

      ctx.waitUntil(
        db
          .insert(activityLogs)
          .values({
            action: "listing_delete_many",
            targetCount: existingListings.length,
            details: `Bulk deleted ${existingListings.length} listings`,
          })
          .then(() => {})
          .catch((e) => {
            console.error("Failed to log bulk activity:", e);
          })
      );

      return {
        success: true,
        deletedCount: existingListings.length,
        notFoundCount: notFoundLabels.length,
      };
    }),
});
