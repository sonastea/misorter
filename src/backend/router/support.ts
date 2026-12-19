import { publicProcedure, router } from "@/backend/trpc";
import { reportFailure } from "@/backend/signoz";
import { getDb } from "@/db/client";
import {
  rateLimits,
  supportSubmissions,
  supportSubmissionTypes,
} from "@/db/schema";
import { createRateLimit, getRequestIp } from "@/utils/rate-limit";
import { SUPPORT_MESSAGE_MAX_LENGTH } from "@/utils/support";
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import * as v from "valibot";

// Hand-written rather than drizzle-orm/valibot's createInsertSchema, whose
// generic column converter added ~10 KiB to the Worker. Mirrors the
// SupportSubmission column constraints plus the form's message limit.
export const SupportInputSchema = v.object({
  type: v.picklist(supportSubmissionTypes),
  topic: v.pipe(
    v.string(),
    v.maxLength(255),
    v.transform((text) => text.replace(/[\r\n]+/g, " "))
  ),
  message: v.pipe(v.string(), v.maxLength(SUPPORT_MESSAGE_MAX_LENGTH)),
  email: v.optional(
    v.nullable(v.pipe(v.string(), v.maxLength(255), v.email()))
  ),
});
type SubmissionEmailPayload = typeof supportSubmissions.$inferInsert;

const supportRateLimit = createRateLimit({
  limit: 5,
  windowSeconds: 3 * 60,
  prefix: "ratelimit:support",
});

// Resend's REST API directly: the SDK added ~150 KiB (MIME/webhook deps) to
// the Worker for this single call.
export const sendSupportEmail = async (payload: SubmissionEmailPayload) => {
  const resendApiKey = process.env.RESEND_API_KEY;
  if (!resendApiKey) {
    throw new Error("ENV var RESEND_API_KEY is not set!");
  }

  const supportFromEmail = process.env.SUPPORT_FROM_EMAIL;
  const supportToEmail = process.env.SUPPORT_TO_EMAIL;

  if (!supportFromEmail || !supportToEmail) {
    throw new Error(
      "Missing one of required env vars: SUPPORT_FROM_EMAIL, SUPPORT_TO_EMAIL"
    );
  }

  const createdAtLocal = payload.createdAt
    ? payload.createdAt.toLocaleString("en-US", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      })
    : "Unknown";

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      // Required: Resend rejects requests without a User-Agent (403).
      "User-Agent": "misorter",
    },
    body: JSON.stringify({
      from: supportFromEmail,
      to: [supportToEmail],
      subject: `[misorter] ${payload.type.toUpperCase()} - ${payload.topic}`,
      text: [
        `Submission ID: ${payload.id}`,
        `Type: ${payload.type}`,
        `Topic: ${payload.topic}`,
        `Email: ${payload.email ?? "Not provided"}`,
        `Created At: ${createdAtLocal}`,
        "",
        payload.message,
      ].join("\n"),
      reply_to: payload.email ?? undefined,
    }),
  });

  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as {
      name?: string;
      message?: string;
    };
    throw new Error(
      `Resend email request failed: ${response.status} ${error.name ?? ""} - ${error.message ?? response.statusText}`
    );
  }
};

export const supportRouter = router({
  submit: publicProcedure
    .input(SupportInputSchema)
    .mutation(async ({ input, ctx }) => {
      const identifier = `support:ip:${getRequestIp(ctx.req)}`;
      const db = getDb();

      // One D1 call: count the request, then save the submission only if
      // the count admitted it (`changes() = 1`: the upsert wrote its row;
      // a denied request writes nothing). The batch runs as one transaction.
      const [admitted, [submission]] = await db.batch([
        supportRateLimit.consume(db, identifier),
        db
          .insert(supportSubmissions)
          .select(
            db
              .select({
                type: sql<SubmissionEmailPayload["type"]>`${input.type}`.as(
                  "type"
                ),
                topic: sql<string>`${input.topic}`.as("topic"),
                message: sql<string>`${input.message}`.as("message"),
                email: sql<string | null>`${input.email ?? null}`.as("email"),
              })
              .from(rateLimits)
              .where(
                and(
                  eq(rateLimits.key, supportRateLimit.key(identifier)),
                  sql`changes() = 1`
                )
              )
          )
          .returning({
            id: supportSubmissions.id,
            type: supportSubmissions.type,
            topic: supportSubmissions.topic,
            message: supportSubmissions.message,
            email: supportSubmissions.email,
            createdAt: supportSubmissions.createdAt,
          }),
      ]);

      if (admitted.length === 0) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message:
            "Too many support submissions. Please wait 3 minutes and try again.",
        });
      }

      if (!submission) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Unable to save support submission.",
        });
      }

      ctx.waitUntil(
        sendSupportEmail(submission).catch(() => {
          console.error("Support email send failed");
          return reportFailure(
            "support.email_failed",
            "support.submit",
            ctx.req
          );
        })
      );

      return {
        success: true,
        id: submission.id,
        receivedAt: submission.createdAt,
      };
    }),
});
