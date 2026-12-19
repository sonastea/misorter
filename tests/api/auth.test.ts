import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JWK,
} from "jose";

// Real RS256 tokens signed with test keys; only Cloudflare's key endpoint is
// faked. Each test gets its own team domain, so the module's key cache never
// carries over between tests.
type KeyPair = { privateKey: CryptoKey; jwk: JWK };
const makeKey = async (kid: string): Promise<KeyPair> => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  return {
    privateKey,
    jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256" },
  };
};
const current = await makeKey("current");
const rotated = await makeKey("rotated");
const stranger = await makeKey("current"); // same kid, different key

let published: JWK[] = [];
let certFetches = 0;
let certStatus = 200;
const realFetch = globalThis.fetch;
const originalAdminEmails = process.env.ADMIN_EMAILS;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.endsWith("/cdn-cgi/access/certs"))
    throw new Error(`Unexpected fetch ${url}`);
  certFetches++;
  return new Response(JSON.stringify({ keys: published }), {
    status: certStatus,
  });
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
  if (originalAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = originalAdminEmails;
});

const AUD = "test-aud";
let team = "";
let teamCount = 0;
beforeEach(() => {
  team = `https://team${++teamCount}.cloudflareaccess.com`;
  process.env.ACCESS_TEAM_DOMAIN = team;
  process.env.ACCESS_AUD = AUD;
  delete process.env.ACCESS_DEV_EMAIL;
  delete process.env.ADMIN_EMAILS;
  published = [current.jwk];
  certFetches = 0;
  certStatus = 200;
});

const { authRouter } = await import("../../src/backend/router/auth");
const { router, protectedProcedure } = await import("../../src/backend/trpc");
const protectedRouter = router({
  who: protectedProcedure.query(({ ctx }) => ctx.user.email),
});

const sign = (
  key: KeyPair = current,
  claims: {
    iss?: string;
    aud?: string;
    exp?: number | string;
    email?: string;
  } = {}
) =>
  new SignJWT({ email: claims.email ?? "admin@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: key.jwk.kid })
    .setSubject("user-1")
    .setIssuer(claims.iss ?? team)
    .setAudience(claims.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(claims.exp ?? "1h")
    .sign(key.privateKey);

const context = (token?: string, url = "https://misorter.com/admin/trpc") => ({
  req: new Request(url, {
    headers: token ? { "cf-access-jwt-assertion": token } : {},
  }),
  resHeaders: new Headers(),
  waitUntil: () => {},
});
const currentUser = (ctx: ReturnType<typeof context>) =>
  authRouter.createCaller(ctx).getCurrentUser();
const who = (ctx: ReturnType<typeof context>) =>
  protectedRouter.createCaller(ctx).who();

test("a valid Access token signs the admin in", async () => {
  const token = await sign();
  expect(await currentUser(context(token))).toEqual({
    id: "user-1",
    email: "admin@example.com",
  });
  expect(await who(context(token))).toBe("admin@example.com");
});

test("blank admin allowlist accepts any verified Access email", async () => {
  process.env.ADMIN_EMAILS = "  ";
  const token = await sign(current, { email: "other@example.com" });
  expect(await who(context(token))).toBe("other@example.com");
  expect(await currentUser(context())).toBeNull();
});

test("admin allowlist matches whole verified emails ignoring case and spaces", async () => {
  process.env.ADMIN_EMAILS = "first@example.com, ADMIN@example.com ,";
  expect(await who(context(await sign()))).toBe("admin@example.com");
  const other = await sign(current, { email: "min@example.com" });
  expect(await currentUser(context(other))).toBeNull();
  await expect(who(context(other))).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  process.env.ADMIN_EMAILS = ", ,";
  expect(await currentUser(context(await sign()))).toBeNull();
});

test("requests without a token are signed out and never fetch keys", async () => {
  expect(await currentUser(context())).toBeNull();
  await expect(who(context())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(certFetches).toBe(0);
});

test("forged, foreign and expired tokens are rejected", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const forged = await sign(stranger); // right kid, wrong key
    const otherApp = await sign(current, { aud: "another-app" });
    const otherTeam = await sign(current, {
      iss: "https://evil.cloudflareaccess.com",
    });
    const expired = await sign(current, {
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const header = btoa(JSON.stringify({ alg: "none" })).replace(/=+$/, "");
    const payload = btoa(
      JSON.stringify({ sub: "x", email: "x@example.com", iss: team, aud: AUD })
    ).replace(/=+$/, "");
    const unsigned = `${header}.${payload}.`;
    for (const token of [
      forged,
      otherApp,
      otherTeam,
      expired,
      unsigned,
      "junk",
    ]) {
      expect(await currentUser(context(token))).toBeNull();
      await expect(who(context(token))).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
    }
  } finally {
    console.warn = warn;
  }
});

test("missing Access configuration fails closed", async () => {
  const token = await sign();
  delete process.env.ACCESS_AUD;
  const error = console.error;
  console.error = () => {};
  try {
    expect(await currentUser(context(token))).toBeNull();
  } finally {
    console.error = error;
  }
});

test("a batched request checks once; keys are cached across requests", async () => {
  const token = await sign();
  const batch = context(token);
  const results = await Promise.all([
    currentUser(batch),
    who(batch),
    who(batch),
  ]);
  expect(results[1]).toBe("admin@example.com");
  expect(batch.resHeaders.get("Server-Timing")).toMatch(
    /^auth;dur=\d+(\.\d)?;desc="session check"$/
  );
  await who(context(token));
  expect(certFetches).toBe(1);
});

test("a token signed with a rotated key refetches the keys once", async () => {
  await who(context(await sign())); // caches [current]
  published = [rotated.jwk, current.jwk];
  expect(await who(context(await sign(rotated)))).toBe("admin@example.com");
  expect(certFetches).toBe(2);
});

test("public API ignores even a valid Access assertion", async () => {
  const token = await sign();
  expect(
    await currentUser(
      context(token, "https://misorter.com/trpc/auth.getCurrentUser")
    )
  ).toBeNull();
  expect(certFetches).toBe(0);
});

test("repeated unknown signing keys trigger only one forced refresh", async () => {
  await who(context(await sign()));
  const token = await sign(rotated);
  expect(await currentUser(context(token))).toBeNull();
  expect(await currentUser(context(token))).toBeNull();
  expect(certFetches).toBe(2);
});

test("failing to fetch the signing keys is a fault, not a sign-out", async () => {
  certStatus = 503;
  await expect(currentUser(context(await sign()))).rejects.toMatchObject({
    code: "INTERNAL_SERVER_ERROR",
  });
});

test("the dev sign-in only applies to localhost", async () => {
  process.env.ACCESS_DEV_EMAIL = "dev@localhost";
  expect(
    await who(context(undefined, "http://127.0.0.1:8787/admin/trpc"))
  ).toBe("dev@localhost");
  expect(await who(context(undefined, "http://localhost:8787/trpc"))).toBe(
    "dev@localhost"
  );
  // Any other host ignores it.
  await expect(
    who(context(undefined, "https://misorter.com/admin/trpc"))
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
});
