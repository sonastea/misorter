import type { WorkerContext } from "@/backend/context";
import { logActivity } from "@/backend/log-activity";
import { reportFailure } from "@/backend/signoz";
import { protectedProcedure, publicProcedure, router } from "@/backend/trpc";
import { DbClient, getDb } from "@/db/client";
import { notices } from "@/db/schema";
import { NOTICE_MESSAGE_MAX, noticeTypes } from "@/utils/notice";
import { getCache } from "@/utils/cache";
import { dropStaleWrite, storeRefreshed } from "@/utils/cache-refresh";
import { TRPCError } from "@trpc/server";
import { desc, gte, isNull, ne, or, sql } from "drizzle-orm";
import * as v from "valibot";

type Notice = typeof notices.$inferSelect;

/**
 * Every notice that has not yet expired, newest first. Cached as a whole so
 * the homepage never waits on D1 for it, and filtered per request so start
 * (`isActive`) and `expiresAt` times still apply to the second.
 *
 * The admin form rewrites this key on every save or removal, and a request
 * refills it on a miss. Every write is checked against the primary afterwards
 * (publishNoticeSchedule), so an older schedule can't land over a newer one.
 * Edits made directly in the database (outside the form) wait for the TTL,
 * which also bounds any write whose check failed.
 *
 * The site shows one notice: the admin form edits a single row and removes
 * any others. The schedule stays a list so older data reads the same way.
 */
export const NOTICE_SCHEDULE_KEY = "notice:schedule";
const NOTICE_SCHEDULE_TTL = 60 * 60; // seconds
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

// Compared as stored: KV holds the schedule as JSON.
const sameSchedule = (a: Notice[], b: Notice[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Stores `schedule`, read from the primary at `now`, then reads the primary
 * again and drops the entry if the schedule changed in between. Never throws;
 * failures are logged.
 *
 * Writers race: a request's cold fill or an earlier save can read schedule A,
 * then land its put after a later save or removal published B. KV has no
 * conditional writes, so each writer checks after its own put instead. If the
 * check runs after B committed, it sees the difference and drops the entry
 * (the next read refills it from the primary). If it runs before, A's put
 * finished before B committed, so B's own write lands after it. Either way
 * the last schedule left in KV's central store is the newest one, or none.
 */
const publishNoticeSchedule = async (
  db: DbClient,
  schedule: Notice[],
  now: Date
) => {
  try {
    await storeRefreshed(
      NOTICE_SCHEDULE_KEY,
      schedule,
      NOTICE_SCHEDULE_TTL,
      now.getTime()
    );
  } catch (e) {
    // The put may still have been applied; check it either way.
    console.error("Cache set error on notice schedule:", e);
    await reportFailure("storage.error", "notice.store");
  }
  try {
    const current = await queryNoticeSchedule(db, now);
    if (!sameSchedule(schedule, current))
      await dropStaleWrite(NOTICE_SCHEDULE_KEY);
  } catch (e) {
    console.error("Cache check error on notice schedule:", e);
    await reportFailure("storage.error", "notice.check");
  }
};

/** Re-reads the schedule from `db` (the primary) and publishes it. */
const refreshNoticeSchedule = async (db: DbClient, now = new Date()) =>
  publishNoticeSchedule(db, await queryNoticeSchedule(db, now), now);

/** Same rule the original query applied in SQL, newest active first. */
const pickActive = (schedule: Notice[], now: Date): Notice | null =>
  schedule.find(
    (notice) =>
      (notice.isActive == null || notice.isActive <= now) &&
      (notice.expiresAt == null || notice.expiresAt >= now)
  ) ?? null;

// The site notice is the newest row; saves remove any older ones.
const newestFirst = [desc(notices.createdAt), desc(notices.id)] as const;

const selectCurrent = (db: DbClient) =>
  db
    .select()
    .from(notices)
    .orderBy(...newestFirst)
    .limit(1);

const findCurrent = async (db: DbClient): Promise<Notice | null> => {
  const [notice] = await selectCurrent(db);
  return notice ?? null;
};

/** The site notice's id as a subquery: NULL when there is none. */
const currentNoticeId = (db: DbClient) =>
  sql`${db
    .select({ id: notices.id })
    .from(notices)
    .orderBy(...newestFirst)
    .limit(1)}`;

/**
 * After a change (or a removal that found nothing, in case KV still holds a
 * notice), write the primary's schedule to KV rather than only deleting the
 * key, which a lagging replica read could refill with the old notice.
 */
const refreshNoticeCache = (ctx: WorkerContext, db: DbClient) =>
  ctx.waitUntil(
    refreshNoticeSchedule(db).catch((e) => {
      console.error("Cache refresh error on notice change:", e);
      return reportFailure("storage.error", "notice.refresh");
    })
  );

export const noticeRouter = router({
  getActive: publicProcedure.query(async ({ ctx }) => {
    const now = new Date();
    const cache = getCache();

    const cached = await cache.get(NOTICE_SCHEDULE_KEY).catch((e) => {
      console.error("Cache get error on notice schedule:", e);
      ctx.waitUntil(
        reportFailure("storage.error", "notice.getActive", ctx.req)
      );
      return null;
    });
    const parsed =
      cached == null ? null : v.safeParse(CachedScheduleSchema, cached);
    if (parsed?.success) return pickActive(parsed.output, now);

    // The primary, not a replica: this fills a long-lived cache entry, which
    // must not capture a replica that has not caught up with a change.
    const db = getDb();
    const schedule = await queryNoticeSchedule(db, now);
    ctx.waitUntil(publishNoticeSchedule(db, schedule, now));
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
      // One batch, which D1 runs as one transaction, serialized with every
      // other write. The upsert targets whichever notice is current when it
      // runs (a NULL id, when there is none, inserts a new row), then older
      // rows are dropped. Reading the current notice in an earlier request
      // instead let two first saves both insert, and let a save based on a
      // stale read delete a notice saved in between.
      const [[existing], [saved]] = await db.batch([
        selectCurrent(db),
        db
          .insert(notices)
          .values({ id: currentNoticeId(db), ...values })
          .onConflictDoUpdate({ target: notices.id, set: values })
          .returning(),
        db.delete(notices).where(ne(notices.id, currentNoticeId(db))),
      ]);

      if (!saved) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to save the notice",
        });
      }

      ctx.changes.notice = {
        before: existing?.message ?? null,
        after: saved.message,
      };
      refreshNoticeCache(ctx, db);
      logActivity(ctx, db, {
        action: "notice_update",
        details: `${existing ? "Updated" : "Created"} ${saved.type} notice`,
      });
      return saved;
    }),

  /** Removes the site notice. */
  delete: protectedProcedure.mutation(async ({ ctx }) => {
    const db = getDb();
    const [[existing]] = await db.batch([
      selectCurrent(db),
      db.delete(notices),
    ]);

    // Refresh even when nothing was deleted, in case KV still holds one,
    // but only log a removal that happened.
    refreshNoticeCache(ctx, db);

    if (!existing) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "No notice to remove",
      });
    }
    ctx.changes.notice = { before: existing.message, after: null };
    logActivity(ctx, db, {
      action: "notice_delete",
      details: "Removed site notice",
    });
    return { success: true };
  }),
});
