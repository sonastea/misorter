import { publicProcedure, protectedProcedure, router } from "@/backend/trpc";
import { DbClient, getDb, getReadDb } from "@/db/client";
import { activityLogs, items, listings, visits } from "@/db/schema";
import { getCache } from "@/utils/cache";
import { TRPCError } from "@trpc/server";
import {
  and,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import type { SQLiteSelect } from "drizzle-orm/sqlite-core";
import { customAlphabet } from "nanoid";
import * as v from "valibot";
import { CreateListSchema } from "@/utils/list-transfer/schema";

const nanoid = customAlphabet(
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  16
);

const escapeLikePattern = (value: string): string =>
  value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");

const TOP_K_LISTS = 5;
const CANDIDATE_POOL_SIZE = 40;
const DAYS_AGO = 5;

const LIST_CACHE_TTL: number = 7 * (60 * 60 * 24); // seconds

// D1 binds at most 100 parameters per statement and each item row binds two
// (value, listingLabel), so large lists are inserted in chunks.
const ITEM_INSERT_CHUNK = 50;

const chunk = <T>(source: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < source.length; i += size) {
    chunks.push(source.slice(i, i + size));
  }
  return chunks;
};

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
export const FEATURED_CANDIDATES_KEY = "featured:candidates";
// The cron (src/server/refresh.ts) re-ranks every 6 hours; this outlives one
// missed run. A delete drops the key, and the next request re-ranks.
export const FEATURED_CANDIDATES_TTL = 12 * 60 * 60; // seconds

// A read replica that has not yet applied a delete can serve the deleted list
// to a racing request, which then writes it back into KV. Deletes drop the
// cache keys a second time once replicas have caught up.
const REPLICA_LAG_GRACE_MS = 10_000;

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

/**
 * The KV cache returns parsed JSON, but entries double-encoded as strings
 * (as the Upstash-era code wrote them) are accepted too.
 */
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

type CandidateRow = {
  id: number;
  label: string;
  title: string;
  createdAt: number;
  updatedAt: number;
};

/**
 * Ranks lists by recent visits. Runs on the primary: after a delete drops the
 * cached pool, a lagging replica could otherwise rank the deleted list again.
 *
 * Lists visited in the last DAYS_AGO days come first (most visits first);
 * visits whose list no longer exists are skipped before the pool is cut. The
 * rest of the pool is filled in label order, which walks the unique label
 * index, so a run reads about 150 rows instead of scanning every list and
 * visit. Labels are random, so label order is an arbitrary but stable mix.
 *
 * `INDEXED BY` is required: left alone, SQLite groups through
 * Visit_listingLabel_idx and scans every visit. The index is declared in
 * src/db/schema.ts; renaming it there makes this query fail loudly.
 */
export const queryFeaturedCandidates = async (
  db: DbClient,
  now = Date.now()
): Promise<FeaturedCandidate[]> => {
  const since = now - DAYS_AGO * 24 * 60 * 60 * 1000;
  const rows = (await db.all(sql`
    WITH recent AS (
      SELECT ${visits.listingLabel} AS listingLabel, count(*) AS visitCount
      FROM ${visits} INDEXED BY Visit_createdAt_listingLabel_idx
      WHERE ${visits.createdAt} >= ${since}
        -- Before LIMIT, so visits left by a deleted list can't take a slot.
        AND EXISTS (
          SELECT 1 FROM ${listings} WHERE ${listings.label} = ${visits.listingLabel}
        )
      GROUP BY ${visits.listingLabel}
      ORDER BY visitCount DESC
      LIMIT ${CANDIDATE_POOL_SIZE}
    )
    SELECT id, label, title, createdAt, updatedAt FROM (
      SELECT l.id, l.label, l.title, l.createdAt, l.updatedAt,
        r.visitCount AS visitCount, 0 AS filler
      FROM recent r JOIN ${listings} l ON l.label = r.listingLabel
      UNION ALL
      SELECT * FROM (
        SELECT id, label, title, createdAt, updatedAt, 0, 1
        FROM ${listings}
        WHERE label NOT IN (SELECT listingLabel FROM recent)
        ORDER BY label
        LIMIT ${CANDIDATE_POOL_SIZE}
      )
    )
    ORDER BY filler, visitCount DESC, label
    LIMIT ${CANDIDATE_POOL_SIZE}
  `)) as CandidateRow[];

  return rows.map((row) => ({
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  }));
};

const loadFeaturedCandidates = async (
  db: DbClient,
  ctx: { waitUntil: (promise: Promise<unknown>) => void }
): Promise<FeaturedCandidate[]> => {
  const candidates = await queryFeaturedCandidates(db);

  ctx.waitUntil(
    getCache()
      .set(FEATURED_CANDIDATES_KEY, candidates, FEATURED_CANDIDATES_TTL)
      .catch((e) => {
        console.error("Cache set error on featured candidates:", e);
      })
  );

  return candidates;
};

/** Drop list caches and the featured pool, which may name these lists. */
const invalidateListCaches = async (labels: string[], context: string) => {
  const drop = () =>
    getCache()
      .del(...labels, FEATURED_CANDIDATES_KEY)
      .catch((e) => {
        console.error(`Cache del error on ${context}:`, e);
      });
  await drop();
  await new Promise((resolve) => setTimeout(resolve, REPLICA_LAG_GRACE_MS));
  await drop();
};

/**
 * Deletes lists with their items and visits in one batch (one implicit
 * transaction), so a failure leaves nothing half-deleted. The schema has no
 * foreign keys (adding them means rebuilding Item and Visit), so children are
 * removed explicitly, through Item_listingLabel_idx and
 * Visit_listingLabel_idx. Children are matched on the requested labels, which
 * also clears rows orphaned before this existed. Items are only inserted in
 * the batch that creates their list, and visits only while their list exists
 * (see updateListingVisited), so no child can be written after this runs.
 */
const deleteListings = async (
  db: DbClient,
  labels: string[]
): Promise<{ label: string }[]> => {
  const [, , deleted] = await db.batch([
    db.delete(items).where(inArray(items.listingLabel, labels)),
    db.delete(visits).where(inArray(visits.listingLabel, labels)),
    db
      .delete(listings)
      .where(inArray(listings.label, labels))
      .returning({ label: listings.label }),
  ]);
  return deleted;
};

const findList = (db: DbClient, label: string) =>
  db.query.listings.findFirst({
    where: { label },
    columns: { label: true, title: true },
    with: {
      items: {
        columns: { value: true },
        orderBy: { id: "asc" },
      },
    },
  });

const VisitSourceSchema = v.picklist(["URL", "FEATURED", "NEW"]);
type VisitSource = v.InferInput<typeof VisitSourceSchema>;

/**
 * Records a visit, only if the list exists. D1 has no interactive
 * transactions; a batch runs its statements in order in one implicit
 * transaction instead. The visit row is selected from the list's own row
 * (one probe of the unique label index), so a missing or concurrently
 * deleted list gets neither the counter bump nor an orphaned visit.
 */
const updateListingVisited = async (label: string, source: VisitSource) => {
  const date = new Date();
  const db = getDb();

  await db.batch([
    db
      .update(listings)
      // The visit counter rides along in the write that already happens.
      .set({ updatedAt: date, visitCount: sql`${listings.visitCount} + 1` })
      .where(eq(listings.label, label)),
    db.insert(visits).select(
      db
        .select({
          createdAt: sql<Date>`${date.getTime()}`.as("createdAt"),
          listingLabel: listings.label,
          source: sql<VisitSource>`${source}`.as("source"),
        })
        .from(listings)
        .where(eq(listings.label, label))
    ),
  ]);
};

export const listingRouter = router({
  get: publicProcedure
    .input(
      v.object({
        label: v.string(),
      })
    )
    .query(async ({ input, ctx }) => {
      const cache = getCache();
      const cachedResult = await cache.get(input.label).catch((e) => {
        console.error("Cache get error:", e);
        return null;
      });

      let list: List | null = null;
      if (cachedResult != null) {
        list = parseCachedList(cachedResult);
        if (!list) {
          console.error("Invalid cached list", input.label, cachedResult);
          ctx.waitUntil(
            cache.del(input.label).catch((delError) => {
              console.error("Cache del error:", delError);
            })
          );
        }
      }

      if (!list) {
        // A replica may briefly lag the primary. Misses are rare (bad links or
        // a list created moments ago), so confirm one on the primary before
        // reporting the list as missing.
        const listing =
          (await findList(getReadDb(), input.label)) ??
          (await findList(getDb(), input.label));

        list = listing || null;

        if (listing) {
          ctx.waitUntil(
            cache.set(input.label, list, LIST_CACHE_TTL).catch((e) => {
              console.error("Cache set error:", e);
            })
          );
        }
      }

      return list;
    }),
  getFeatured: publicProcedure.query(async ({ ctx }) => {
    const cache = getCache();
    // A warm cache answers without touching D1. The cron in
    // src/server/refresh.ts keeps the candidate pool warm.
    const candidates =
      parseCandidates(
        await cache.get(FEATURED_CANDIDATES_KEY).catch((e) => {
          console.error("Cache get error on featured candidates:", e);
          return null;
        })
      ) ?? (await loadFeaturedCandidates(getDb(), ctx));

    if (candidates.length === 0) return [];

    // Always show the top list first, then a fresh random pick of the rest.
    const selected = [
      candidates[0],
      ...sample(candidates.slice(1), TOP_K_LISTS - 1),
    ];
    const labels = selected.map(({ label }) => label);

    // Reuse the per-list cache that `get` maintains for the items.
    const cachedLists = await cache.getMany(labels).catch((e) => {
      console.error("Cache bulk get error on featured lists:", e);
      return labels.map(() => null);
    });
    const listsByLabel = new Map<string, Pick<List, "title" | "items">>();
    cachedLists.forEach((cached, index) => {
      const list = parseCachedList(cached);
      if (list) listsByLabel.set(labels[index], list);
    });

    const missing = labels.filter((label) => !listsByLabel.has(label));
    if (missing.length > 0) {
      // Rows are grouped per list below, so (listingLabel, id) order is all
      // that matters. It is also the index order of Item_listingLabel_idx, so
      // SQLite skips sorting every fetched item by id (about half the rows
      // read).
      const rows = await getReadDb()
        .select({ value: items.value, listingLabel: items.listingLabel })
        .from(items)
        .where(inArray(items.listingLabel, missing))
        .orderBy(items.listingLabel, items.id);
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
          cache.set(label, list, LIST_CACHE_TTL).catch((e) => {
            console.error("Cache set error on featured lists:", e);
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
      const itemChunks = chunk(
        input.items.map((item) => ({
          value: item.value,
          listingLabel: newLabel,
        })),
        ITEM_INSERT_CHUNK
      );

      // D1 has no interactive transactions. A batch runs its statements in
      // order inside one implicit transaction and one round trip, so a failed
      // item insert rolls back the listing too.
      const [[listing], ...itemResults] = await db.batch([
        db
          .insert(listings)
          .values({
            label: newLabel,
            title: input.title,
            // Items are only ever inserted here, with their list.
            itemCount: input.items.length,
          })
          .returning({ label: listings.label, title: listings.title }),
        ...itemChunks.map((rows) =>
          db
            .insert(items)
            .values(rows)
            .returning({ id: items.id, value: items.value })
        ),
      ]);
      const insertedItems = itemResults.flat();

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

      const result = {
        ...listing,
        items: insertedItems
          .sort((a, b) => a.id - b.id)
          .map(({ value }) => ({ value })),
      };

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
          console.error("Failed to record visit:", e);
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
  getAllPaginated: protectedProcedure
    .input(
      v.object({
        limit: v.optional(
          v.pipe(v.number(), v.minValue(1), v.maxValue(100)),
          10
        ),
        offset: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
        query: v.optional(v.pipe(v.string(), v.trim())),
        filter: v.optional(v.picklist(["has-items", "empty", "visited"])),
      })
    )
    .query(async ({ input }) => {
      const db = getDb();
      // Stored counters (see the Listing schema) instead of probing Item and
      // Visit per list. Empty is served by the partial Listing_empty_idx.
      const filterClause =
        input.filter &&
        {
          "has-items": gt(listings.itemCount, 0),
          empty: eq(listings.itemCount, 0),
          visited: gt(listings.visitCount, 0),
        }[input.filter];
      const searchQuery = input.query?.trim() || undefined;

      const whereClause = searchQuery
        ? (() => {
            // SQLite LIKE is case-insensitive for ASCII, like Postgres ILIKE
            // (but unlike ILIKE, not for other scripts).
            const pattern = `%${escapeLikePattern(searchQuery)}%`;
            return or(
              sql`${listings.label} LIKE ${pattern} ESCAPE '\\'`,
              sql`${listings.title} LIKE ${pattern} ESCAPE '\\'`,
              exists(
                db
                  .select()
                  .from(items)
                  .where(
                    and(
                      eq(items.listingLabel, listings.label),
                      sql`${items.value} LIKE ${pattern} ESCAPE '\\'`
                    )
                  )
              )
            );
          })()
        : undefined;

      const where = and(whereClause, filterClause);
      // Newest first. Same order as createdAt DESC: both are assigned once at
      // insert and never change (verified identical on production), but id
      // is the primary key, so SQLite walks it and stops after the page
      // instead of scanning and sorting every list.
      const pageOf = <T extends SQLiteSelect>(query: T) =>
        query
          .where(where)
          .orderBy(desc(listings.id))
          .limit(input.limit)
          .offset(input.offset);
      const pageQuery = pageOf(
        db
          .select({
            id: listings.id,
            label: listings.label,
            title: listings.title,
            createdAt: listings.createdAt,
            updatedAt: listings.updatedAt,
            itemCount: listings.itemCount,
            visitCount: listings.visitCount,
          })
          .from(listings)
          .$dynamic()
      );
      const countQuery = db
        .select({ count: count() })
        .from(listings)
        .where(where);
      const itemsQuery = (labels: string[] | SQLWrapper) =>
        db
          .select({
            id: items.id,
            value: items.value,
            listingLabel: items.listingLabel,
          })
          .from(items)
          .where(inArray(items.listingLabel, labels))
          // Grouped per list below; index order avoids a full sort.
          .orderBy(items.listingLabel, items.id);

      // One D1 round trip (a batch, read as one consistent snapshot) instead
      // of two in a row. Items select the page's lists with a subquery, which
      // re-reads the page (about 50 rows). A search page is expensive to
      // repeat (it scans item values), so searches fetch items in a second
      // trip using the labels the first one returned.
      let listingsResult: Awaited<typeof pageQuery>;
      let countResult: Awaited<typeof countQuery>;
      let allItems: Awaited<ReturnType<typeof itemsQuery>>;
      if (searchQuery) {
        [listingsResult, countResult] = await db.batch([pageQuery, countQuery]);
        allItems = listingsResult.length
          ? await itemsQuery(listingsResult.map((l) => l.label))
          : [];
      } else {
        const pageLabels = pageOf(
          db.select({ label: listings.label }).from(listings).$dynamic()
        );
        [listingsResult, countResult, allItems] = await db.batch([
          pageQuery,
          countQuery,
          itemsQuery(pageLabels),
        ]);
      }
      const totalCountResult = countResult[0]?.count ?? 0;

      const itemsByLabel = allItems.reduce(
        (acc, item) => {
          if (!acc[item.listingLabel]) acc[item.listingLabel] = [];
          acc[item.listingLabel].push({ id: item.id, value: item.value });
          return acc;
        },
        {} as Record<string, { id: number; value: string }[]>
      );

      return {
        listings: listingsResult.map((listing) => ({
          ...listing,
          items: itemsByLabel[listing.label] || [],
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

      const [deleted] = await deleteListings(db, [input.label]);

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

      const existingListings = await deleteListings(db, input.labels);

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
