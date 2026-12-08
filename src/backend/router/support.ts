import { publicProcedure, router } from "@/backend/trpc";
import { getDb } from "@/db/client";
import { supportSubmissions, supportSubmissionTypes } from "@/db/schema";
import { createRateLimit, getRequestIp } from "@/utils/rate-limit";
import { TRPCError } from "@trpc/server";
import * as v from "valibot";

// Hand-written rather than drizzle-orm/valibot's createInsertSchema, whose
// generic column converter added ~10 KiB to the Worker. Mirrors the
// SupportSubmission column constraints (tests/api/support.test.ts checks).
export const SupportInputSchema = v.object({
  type: v.picklist(supportSubmissionTypes),
  topic: v.pipe(v.string(), v.maxLength(255)),
  message: v.string(),
  email: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(255)))),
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
      const ip = getRequestIp(ctx.req);
      const ratelimitResult = await supportRateLimit.limit(`support:ip:${ip}`);

      if (!ratelimitResult.success) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message:
            "Too many support submissions. Please wait 3 minutes and try again.",
        });
      }

      const db = getDb();
      const [submission] = await db
        .insert(supportSubmissions)
        .values({
          type: input.type,
          topic: input.topic,
          message: input.message,
          email: input.email,
        })
        .returning({
          id: supportSubmissions.id,
          type: supportSubmissions.type,
          topic: supportSubmissions.topic,
          message: supportSubmissions.message,
          email: supportSubmissions.email,
          createdAt: supportSubmissions.createdAt,
        });

      if (!submission) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Unable to save support submission.",
        });
      }

      ctx.waitUntil(
        sendSupportEmail(submission).catch((error) => {
          console.error("Support email send failed:", error);
        })
      );

      return {
        success: true,
        id: submission.id,
        receivedAt: submission.createdAt,
      };
    }),
});
