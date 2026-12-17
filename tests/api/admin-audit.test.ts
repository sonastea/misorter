import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../../src/backend/trpc";
import { authRouter } from "../../src/backend/router/auth";

const keys = await generateKeyPair("RS256");
const jwk = await exportJWK(keys.publicKey);
const team = "https://audit.cloudflareaccess.com";
const endpoint = "https://collector.example.com/v1/logs";
const originalFetch = globalThis.fetch;
const env = { ...process.env };
const markers = new Map<string, unknown>();
const background: Promise<unknown>[] = [];
const exportsSent: RequestInit[] = [];
const telegram: RequestInit[] = [];
const telegramSecret = JSON.stringify({
  botToken: "123:private-token",
  chatId: -12345,
  messageThreadId: 7,
});
let telegramReply: () => Response;
let status = 200;

mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async (key: string) => markers.get(key),
    set: async (key: string, value: unknown) => markers.set(key, value),
  }),
}));

beforeEach(() => {
  markers.clear();
  background.length = exportsSent.length = 0;
  telegram.length = 0;
  telegramReply = () => Response.json({ ok: true });
  delete process.env.ADMIN_TELEGRAM;
  status = 200;
  process.env.ACCESS_TEAM_DOMAIN = team;
  process.env.ACCESS_AUD = "admin";
  process.env.SIGNOZ_LOGS_ENDPOINT = JSON.stringify({
    url: endpoint,
    token: "collector-secret",
  });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === `${team}/cdn-cgi/access/certs`)
      return Response.json({ keys: [jwk] });
    if (url === "https://api.telegram.org/bot123:private-token/sendMessage") {
      telegram.push(init ?? {});
      return telegramReply();
    }
    exportsSent.push(init ?? {});
    if (url !== endpoint || !init) throw new Error("Unexpected request");
    return Response.json({}, { status });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env = { ...env };
});

const api = router({
  auth: authRouter,
  read: protectedProcedure.query(() => "private result"),
  listing: router({
    featuredStatus: protectedProcedure.query(() => "cached"),
  }),
  remove: protectedProcedure.mutation(() => {
    throw new TRPCError({ code: "NOT_FOUND", message: "private error" });
  }),
});
const sign = () =>
  new SignJWT({ email: "admin@example.com" })
    .setIssuer(team)
    .setAudience("admin")
    .setSubject("admin-id")
    .setExpirationTime("1h")
    .setProtectedHeader({ alg: "RS256" })
    .sign(keys.privateKey);
const caller = (jwt: string, ip = "203.0.113.142") =>
  api.createCaller({
    req: new Request("https://misorter.com/admin/trpc", {
      headers: {
        "cf-access-jwt-assertion": jwt,
        "cf-connecting-ip": ip,
        "cf-ipcountry": "CA",
        "cf-ray": "1234567890abcdef-YYZ",
      },
    }),
    resHeaders: new Headers(),
    waitUntil: (task) => background.push(task),
  });

test("one session event across batches and one sanitized record per protected call", async () => {
  const jwt = await sign();
  const batch = caller(jwt);
  await Promise.all([batch.auth.getCurrentUser(), batch.read()]);
  await Promise.all(background);
  await expect(caller(jwt).remove()).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await Promise.all(background);
  const bodies = exportsSent.map((request) => {
    expect(new Headers(request.headers).get("authorization")).toBe(
      "Bearer collector-secret"
    );
    const text = String(request.body);
    expect(text).not.toContain(jwt);
    expect(text).not.toMatch(/private|admin@example|collector-secret/);
    expect(text).toContain(`"stringValue":"misorter"`);
    expect(text).toContain("admin-id");
    expect(text).toContain("1234567890abcdef-YYZ");
    return JSON.parse(text).resourceLogs[0].scopeLogs[0].logRecords[0].body
      .stringValue;
  });
  expect(bodies.sort()).toEqual([
    "admin.mutation remove NOT_FOUND",
    "admin.query read success",
    "admin.session observed success",
  ]);
});

test("unsigned requests cannot generate admin notifications", async () => {
  process.env.ADMIN_TELEGRAM = telegramSecret;
  await expect(caller("").read()).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  expect(background).toHaveLength(0);
  expect(telegram).toHaveLength(0);
});

test("a successful status poll records the session but only other reads enter the audit log", async () => {
  const jwt = await sign();
  await caller(jwt).listing.featuredStatus();
  await Promise.all(background);
  await caller(jwt).listing.featuredStatus();
  await caller(jwt).read();
  await Promise.all(background);
  expect(exportsSent).toHaveLength(2);
  expect(String(exportsSent[0].body)).toContain(
    "admin.session observed success"
  );
  expect(String(exportsSent[1].body)).toContain("admin.query read success");
  expect(String(exportsSent[1].body)).toContain('"stringValue":"audit_only"');
});

test("sessions and writes include masked origins in Telegram, reads and admin IDs stay in audit logs", async () => {
  process.env.ADMIN_TELEGRAM = telegramSecret;
  const jwt = await sign();
  await caller(jwt).read();
  await Promise.all(background);
  for (const ip of ["2001:db8:fe:1234::1", "2001:db8:fe:1234::2"]) {
    await expect(caller(jwt, ip).remove()).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await Promise.all(background);
  }
  expect(telegram).toHaveLength(3);
  expect(exportsSent).toHaveLength(4);
  const messages = telegram.map((req) => JSON.parse(String(req.body)));
  expect(messages[0]).toMatchObject({ chat_id: -12345, message_thread_id: 7 });
  expect(messages[0].text).toContain("New admin session");
  expect(messages[0].text).toContain("Origin: CA · 203.0.113.0/24");
  for (const message of messages.slice(1)) {
    expect(message.text).toContain("NOT_FOUND");
    expect(message.text).toContain("Origin: CA · 2001:db8:fe::/48");
  }
  const audit = exportsSent.map((req) => String(req.body)).join("");
  expect(audit).toContain("203.0.113.0/24");
  expect(audit).toContain("2001:db8:fe::/48");
  expect(audit).toContain("admin-id");
  expect(JSON.stringify(telegram)).not.toContain("admin-id");
  for (const sent of [exportsSent, telegram]) {
    const bodies = sent.map((req) => String(req.body)).join("");
    expect(bodies).toContain("CA");
    expect(bodies).not.toMatch(/113\.142|fe:1234|private|admin@example/);
    expect(bodies).not.toContain(jwt);
    for (const req of sent) expect(req.redirect).toBe("manual");
  }
});

test("Telegram rejection still exports the event for the SigNoz fallback", async () => {
  process.env.ADMIN_TELEGRAM = telegramSecret;
  telegramReply = () => Response.json({ ok: false }, { status: 403 });
  const log = console.error;
  const errors = mock(() => {});
  console.error = errors;
  try {
    await caller(await sign()).auth.getCurrentUser();
    await Promise.all(background);
    expect(telegram).toHaveLength(1);
    expect(String(exportsSent[0].body)).toContain('"stringValue":"failed"');
    expect(JSON.stringify(errors.mock.calls)).not.toContain("private-token");
  } finally {
    console.error = log;
  }
});

test.each(["sent", "unknown"])(
  "retrying an audit export preserves Telegram status %s without resending",
  async (delivery) => {
    process.env.ADMIN_TELEGRAM = telegramSecret;
    if (delivery === "unknown")
      telegramReply = () => {
        throw new DOMException("private-token", "TimeoutError");
      };
    const jwt = await sign();
    const log = console.error;
    const errors = mock(() => {});
    console.error = errors;
    try {
      for (const code of [503, 200, 200]) {
        status = code;
        await caller(jwt).auth.getCurrentUser();
        await Promise.all(background);
      }
      expect(telegram).toHaveLength(1);
      expect(exportsSent).toHaveLength(2);
      for (const request of exportsSent) {
        const record = JSON.parse(String(request.body)).resourceLogs[0]
          .scopeLogs[0].logRecords[0];
        expect(record.attributes).toContainEqual({
          key: "admin.telegram",
          value: { stringValue: delivery },
        });
      }
      expect(JSON.stringify(errors.mock.calls)).not.toContain("private-token");
    } finally {
      console.error = log;
    }
  }
);

test("an unreadable Telegram response suppresses session retries without SigNoz", async () => {
  delete process.env.SIGNOZ_LOGS_ENDPOINT;
  process.env.ADMIN_TELEGRAM = telegramSecret;
  telegramReply = () => new Response("truncated");
  const jwt = await sign();
  const log = console.error;
  console.error = () => {};
  try {
    await caller(jwt).auth.getCurrentUser();
    await Promise.all(background);
    await caller(jwt).auth.getCurrentUser();
    await Promise.all(background);
    expect(telegram).toHaveLength(1);
    expect(exportsSent).toHaveLength(0);
  } finally {
    console.error = log;
  }
});

test("invalid endpoint secrets never send credentials or interrupt admin calls", async () => {
  const jwt = await sign();
  const log = console.error;
  const errors = mock(() => {});
  console.error = errors;
  try {
    for (const secret of [
      "invalid JSON",
      JSON.stringify({ url: endpoint }),
      JSON.stringify({ url: endpoint, token: " " }),
      JSON.stringify({
        url: "http://collector.example.com/v1/logs",
        token: "collector-secret",
      }),
      JSON.stringify({
        url: `${endpoint}?token=collector-secret`,
        token: "collector-secret",
      }),
    ]) {
      process.env.SIGNOZ_LOGS_ENDPOINT = secret;
      expect(await caller(jwt).read()).toBe("private result");
      await Promise.all(background);
    }
    expect(errors).toHaveBeenCalledTimes(10);
    expect(JSON.stringify(errors.mock.calls)).not.toContain("collector-secret");
    expect(exportsSent).toHaveLength(0);
    expect(markers.size).toBe(0);
  } finally {
    console.error = log;
  }
});

test("a collector outage preserves the API result and allows a later session retry", async () => {
  const jwt = await sign();
  status = 503;
  const log = console.error;
  console.error = () => {};
  try {
    expect(await caller(jwt).read()).toBe("private result");
    await Promise.all(background);
    expect(markers.size).toBe(0);
    status = 200;
    await caller(jwt).auth.getCurrentUser();
    await Promise.all(background);
    expect(markers.size).toBe(1);
  } finally {
    console.error = log;
  }
});
