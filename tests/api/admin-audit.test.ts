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
const markers = new Set<string>();
const background: Promise<unknown>[] = [];
const exportsSent: RequestInit[] = [];
let status = 200;

mock.module("../../src/utils/cache", () => ({
  getCache: () => ({
    get: async (key: string) => markers.has(key),
    set: async (key: string) => markers.add(key),
  }),
}));

beforeEach(() => {
  markers.clear();
  background.length = exportsSent.length = 0;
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
const caller = (jwt: string) =>
  api.createCaller({
    req: new Request("https://misorter.com/admin/trpc", {
      headers: { "cf-access-jwt-assertion": jwt },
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
  await expect(caller("").read()).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  expect(background).toHaveLength(0);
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
