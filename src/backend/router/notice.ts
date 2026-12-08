import { protectedProcedure, publicProcedure, router } from "@/backend/trpc";
import { DbClient, getDb } from "@/db/client";
import { activityLogs, notices } from "@/db/schema";
import { NOTICE_MESSAGE_MAX, noticeTypes } from "@/utils/notice";
import { getCache } from "@/utils/cache";
import { storeRefreshed } from "@/utils/cache-refresh";
import { TRPCError } from "@trpc/server";
import { desc, eq, gte, isNull, ne, or } from "drizzle-orm";
import * as v from "valibot";

type Notice = typeof notices.$inferSelect;

/**
 * Every notice that has not yet expired, newest first. Cached as a whole so
 * the homepage never waits on D1 for it, and filtered per request so start
 * (`isActive`) and `expiresAt` times still apply to the second.
 *
 * The admin form rewrites this key on every save or removal, so the cache can
 * live long; a request refills it on a miss. Only edits made directly in the
 * database (outside the form) wait for the TTL.
 *
 * The site shows one notice: the admin form edits a single row and removes
 * any others. The schedule stays a list so older data reads the same way.
 */
export const NOTICE_SCHEDULE_KEY = "notice:schedule";
const NOTICE_SCHEDULE_TTL = 24 * 60 * 60; // seconds
const NOTICE_SCHEDULE_LIMIT = 100;

const isoDate = v.pipe(v.string(), v.isoTimestamp(), v.toDate());
const CachedScheduleSchema = v.array(
  v.object({
    id: v.number(),
    message: v.string(),
    type: v.picklist(noticeTypes),
    isActive: v.nullable(isoDate),
    expiresAt: v.nullable(isoDate),
    createdAt: isoDate,
    updatedAt: isoDate,
  })
);

export const NoticeInputSchema = v.pipe(
  v.object({
    message: v.pipe(
      v.string(),
      v.trim(),
      v.minLength(1, "Enter a message."),
      v.maxLength(
        NOTICE_MESSAGE_MAX,
        `Keep the message under ${NOTICE_MESSAGE_MAX} characters.`
      )
    ),
    type: v.picklist(noticeTypes),
    /** When the banner starts showing; null shows it immediately. */
    startsAt: v.nullable(v.date()),
    /** When the banner stops showing; null keeps it up until removed. */
    expiresAt: v.nullable(v.date()),
  }),
  v.check(
    ({ startsAt, expiresAt }) =>
      !startsAt || !expiresAt || expiresAt > startsAt,
    "The end time must be after the start time."
  )
);

export const queryNoticeSchedule = (
  db: DbClient,
  now = new Date()
): Promise<Notice[]> =>
  db
    .select()
    .from(notices)
    .where(or(isNull(notices.expiresAt), gte(notices.expiresAt, now)))
    .orderBy(desc(notices.createdAt))
    .limit(NOTICE_SCHEDULE_LIMIT);

/** Re-reads the schedule from `db` (the primary) and stores it in KV. */
const refreshNoticeSchedule = async (db: DbClient, now = Date.now()) =>
  storeRefreshed(
    NOTICE_SCHEDULE_KEY,
    await queryNoticeSchedule(db, new Date(now)),
    NOTICE_SCHEDULE_TTL,
    now
  );

/** Same rule the original query applied in SQL, newest active first. */
const pickActive = (schedule: Notice[], now: Date): Notice | null =>
  schedule.find(
    (notice) =>
      (notice.isActive == null || notice.isActive <= now) &&
      (notice.expiresAt == null || notice.expiresAt >= now)
  ) ?? null;

const findCurrent = async (db: DbClient): Promise<Notice | null> => {
  const [notice] = await db
    .select()
    .from(notices)
    .orderBy(desc(notices.createdAt), desc(notices.id))
    .limit(1);
  return notice ?? null;
};

type Background = { waitUntil: (promise: Promise<unknown>) => void };

/**
 * After a change, write the primary's schedule to KV (rather than only
 * deleting the key, which a lagging replica read could refill with the old
 * notice) and record the change in the activity log.
 */
const afterNoticeChange = (
  ctx: Background,
  db: DbClient,
  action: "notice_update" | "notice_delete",
  details: string
) => {
  ctx.waitUntil(
    refreshNoticeSchedule(db).catch((e) => {
      console.error("Cache refresh error on notice change:", e);
    })
  );
  ctx.waitUntil(
    db
      .insert(activityLogs)
      .values({ action, targetCount: 1, details })
      .then(() => {})
      .catch((e) => {
        console.error("Failed to log notice activity:", e);
      })
  );
};

export const noticeRouter = router({
  getActive: publicProcedure.query(async ({ ctx }) => {
    const now = new Date();
    const cache = getCache();

    const cached = await cache.get(NOTICE_SCHEDULE_KEY).catch((e) => {
      console.error("Cache get error on notice schedule:", e);
      return null;
    });
    const parsed =
      cached == null ? null : v.safeParse(CachedScheduleSchema, cached);
    if (parsed?.success) return pickActive(parsed.output, now);

    // The primary, not a replica: this fills a long-lived cache entry, which
    // must not capture a replica that has not caught up with a change.
    const schedule = await queryNoticeSchedule(getDb(), now);
    ctx.waitUntil(
      cache
        .set(NOTICE_SCHEDULE_KEY, schedule, NOTICE_SCHEDULE_TTL)
        .catch((e) => {
          console.error("Cache set error on notice schedule:", e);
        })
    );
    return pickActive(schedule, now);
  }),

  /** The site notice as stored, including scheduled or expired ones. */
  getCurrent: protectedProcedure.query(() => findCurrent(getDb())),

  /** Creates the site notice, or replaces it if one exists. */
  upsert: protectedProcedure
    .input(NoticeInputSchema)
    .mutation(async ({ input, ctx }) => {
      const now = new Date();
      if (input.expiresAt && input.expiresAt <= now) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "The end time must be in the future.",
        });
      }

      const db = getDb();
      const values = {
        message: input.message,
        type: input.type,
        isActive: input.startsAt,
        expiresAt: input.expiresAt,
        updatedAt: now,
      };
      const current = await findCurrent(db);

      let saved: Notice | undefined;
      if (current) {
        // One batch (one implicit transaction): edit the current notice and
        // drop any older rows so only one notice exists.
        const [updated] = await db.batch([
          db
            .update(notices)
            .set(values)
            .where(eq(notices.id, current.id))
            .returning(),
          db.delete(notices).where(ne(notices.id, current.id)),
        ]);
        saved = updated[0];
      } else {
        [saved] = await db.insert(notices).values(values).returning();
      }

      if (!saved) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to save the notice",
        });
      }

      afterNoticeChange(
        ctx,
        db,
        "notice_update",
        `${current ? "Updated" : "Created"} ${saved.type} notice`
      );
      return saved;
    }),

  /** Removes the site notice. */
  delete: protectedProcedure.mutation(async ({ ctx }) => {
    const db = getDb();
    const deleted = await db.delete(notices).returning({ id: notices.id });

    // Refresh even when nothing was deleted, in case KV still holds one.
    afterNoticeChange(ctx, db, "notice_delete", "Removed site notice");

    if (deleted.length === 0) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "No notice to remove",
      });
    }
    return { success: true };
  }),
});
