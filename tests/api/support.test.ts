import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createInsertSchema } from "drizzle-orm/valibot";
import * as v from "valibot";
import {
  SupportInputSchema,
  sendSupportEmail,
  supportRouter,
} from "../../src/backend/router/support";
import * as db from "../../src/db/client";
import { supportSubmissions } from "../../src/db/schema";
import { getRequestIp } from "../../src/utils/rate-limit";

const realFetch = globalThis.fetch;
const env = { ...process.env };
let requests: { url: string; init: RequestInit }[] = [];
let reply: Response;

beforeEach(() => {
  requests = [];
  reply = Response.json({ id: "email_1" });
  process.env.RESEND_API_KEY = "re_test";
  process.env.SUPPORT_FROM_EMAIL = "from@example.com";
  process.env.SUPPORT_TO_EMAIL = "to@example.com";
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return reply;
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...env };
});

const payload = {
  id: 7,
  type: "help" as const,
  topic: "Broken",
  message: "It broke",
  email: "user@example.com",
  createdAt: undefined,
};

test("posts the submission to the Resend REST API", async () => {
  await sendSupportEmail(payload);

  expect(requests).toHaveLength(1);
  const [{ url, init }] = requests;
  expect(url).toBe("https://api.resend.com/emails");
  expect(init.method).toBe("POST");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer re_test");
  expect(new Headers(init.headers).get("user-agent")).toBe("misorter");
  expect(JSON.parse(String(init.body))).toEqual({
    from: "from@example.com",
    to: ["to@example.com"],
    subject: "[misorter] HELP - Broken",
    text: [
      "Submission ID: 7",
      "Type: help",
      "Topic: Broken",
      "Email: user@example.com",
      "Created At: Unknown",
      "",
      "It broke",
    ].join("\n"),
    reply_to: "user@example.com",
  });
});

test("omits reply_to without a submitter email", async () => {
  await sendSupportEmail({ ...payload, email: null });
  const body = JSON.parse(String(requests[0].init.body));
  expect("reply_to" in body).toBe(false);
  expect(body.text).toContain("Email: Not provided");
});

test("rejects with the provider error on a failed response", async () => {
  reply = Response.json(
    { name: "validation_error", message: "Invalid from" },
    { status: 422 }
  );
  await expect(sendSupportEmail(payload)).rejects.toThrow(
    "Resend email request failed: 422 validation_error - Invalid from"
  );
});

test("fails before any request when configuration is missing", async () => {
  delete process.env.RESEND_API_KEY;
  await expect(sendSupportEmail(payload)).rejects.toThrow("RESEND_API_KEY");
  process.env.RESEND_API_KEY = "re_test";
  delete process.env.SUPPORT_TO_EMAIL;
  await expect(sendSupportEmail(payload)).rejects.toThrow("SUPPORT_TO_EMAIL");
  expect(requests).toHaveLength(0);
});

test.each([
  [
    { "cf-connecting-ip": " 1.1.1.1 ", "x-forwarded-for": "2.2.2.2" },
    "1.1.1.1",
  ],
  [
    { "cf-connecting-ip": " ", "x-forwarded-for": " 2.2.2.2 , 3.3.3.3" },
    "unknown",
  ],
  [{ "cf-connecting-ip": "2001:db8::1" }, "2001:db8:0:0::/64"],
  [{ "cf-connecting-ip": "2001:0DB8:0000:0:1:2:3:4" }, "2001:db8:0:0::/64"],
  [{ "cf-connecting-ip": "2001:db8:0:1::" }, "2001:db8:0:1::/64"],
  [{ "x-forwarded-for": " ,3.3.3.3" }, "unknown"],
  [{}, "unknown"],
])("getRequestIp(%o) -> %s", (headers, expected) => {
  expect(getRequestIp(new Request("https://x.test", { headers }))).toBe(
    expected
  );
});

test("support accepts 2000 characters and rejects 2001 before accessing storage", async () => {
  const input = {
    type: "help" as const,
    topic: "Bug",
    message: "x".repeat(2000),
  };
  expect(v.parse(SupportInputSchema, input)).toEqual(input);

  const caller = supportRouter.createCaller({
    req: new Request("http://localhost/trpc"),
    resHeaders: new Headers(),
    waitUntil: () => {},
  });
  const getDb = spyOn(db, "getDb");
  try {
    await expect(
      caller.submit({ ...input, message: input.message + "x" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getDb).not.toHaveBeenCalled();
  } finally {
    getDb.mockRestore();
  }
});

test("support requires a valid reply address and a single-line subject", () => {
  expect(
    v.safeParse(SupportInputSchema, { ...payload, email: "x".repeat(255) })
      .success
  ).toBe(false);
  expect(
    v.parse(SupportInputSchema, { ...payload, topic: "Bug\r\nreport" }).topic
  ).toBe("Bug report");
});

test("the support input schema matches table constraints for valid email formats", () => {
  const generated = createInsertSchema(supportSubmissions);
  const long = "x".repeat(256);
  const cases: unknown[] = [
    { type: "help", topic: "Bug", message: "Hi" },
    { type: "feedback", topic: "x".repeat(255), message: "", email: null },
    { type: "help", topic: "Bug", message: "Hi", email: "a@b.com" },
    { type: "help", topic: "Bug", message: "Hi", email: long },
    { type: "help", topic: long, message: "Hi" },
    { type: "other", topic: "Bug", message: "Hi" },
    { type: "help", message: "Hi" },
    { type: "help", topic: "Bug" },
    { type: "help", topic: 1, message: "Hi" },
    { type: "help", topic: "Bug", message: "Hi", email: 5 },
    null,
    "help",
  ];
  for (const input of cases) {
    const ours = v.safeParse(SupportInputSchema, input);
    expect([input, ours.success]).toEqual([
      input,
      v.safeParse(generated, input).success,
    ]);
    if (ours.success) expect(ours.output).toEqual(input as typeof ours.output);
  }
});

test("client-supplied id and createdAt are stripped, not stored", () => {
  // Intentional difference from createInsertSchema, which validated these:
  // the database assigns both, so the router never reads them.
  const result = v.safeParse(SupportInputSchema, {
    type: "help",
    topic: "Bug",
    message: "Hi",
    id: "not-a-number",
    createdAt: "yesterday",
  });
  expect(result.success).toBe(true);
  expect(result.output).toEqual({ type: "help", topic: "Bug", message: "Hi" });
});
