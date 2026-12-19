import type { Context } from "@/backend/context";
import { auditAdmin } from "@/backend/admin-audit";
import {
  createLocalJWKSet,
  errors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from "jose";

/**
 * Admin authentication with Cloudflare Access.
 *
 * Access sits in front of `/admin` (the dashboard and its API under
 * `/admin/trpc`): unauthenticated visitors get Cloudflare's login page and
 * never reach the Worker. Requests that pass carry a signed application token
 * in the `Cf-Access-Jwt-Assertion` header, which is verified here, locally,
 * against the team's public keys (fetched once, then cached). Every admin
 * procedure checks it, so calling one through the public `/trpc` path (no
 * token there) is rejected too.
 *
 * Configuration (wrangler.jsonc `vars`, not secrets):
 * - ACCESS_TEAM_DOMAIN: https://<team>.cloudflareaccess.com
 * - ACCESS_AUD: the Access application's Audience (AUD) tag
 * Missing configuration fails closed: nobody is signed in.
 *
 * Local development (`bun dev`) is not behind Access. ACCESS_DEV_EMAIL, set
 * only in the never-deployed `dev` environment, signs requests to localhost
 * in as that address. It is ignored on any other host, and a test keeps it
 * out of the deployed configuration.
 */
export type AdminUser = { id: string; email: string };

const KEYS_TTL_MS = 60 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 30_000;
let lastRefresh: { teamDomain: string; at: number } | undefined;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

let keyCache:
  { teamDomain: string; fetchedAt: number; keys: JWTVerifyGetKey } | undefined;

// tRPC batches several procedures into one HTTP request, each of which checks
// the session. Keyed by the request, every procedure in a batch shares one
// check; entries are dropped with the request.
const verifiedByRequest = new WeakMap<Request, Promise<AdminUser | null>>();

/** Verifies the Access token at most once per HTTP request. */
export function getVerifiedUser(ctx: Context): Promise<AdminUser | null> {
  let verified = verifiedByRequest.get(ctx.req);
  if (!verified) {
    const started = performance.now();
    verified = verifyUser(ctx).finally(() => {
      // Exposed as Server-Timing so the cost of the session check is visible
      // per request (DevTools → Network → Timing, or Workers logs).
      ctx.resHeaders.append(
        "Server-Timing",
        `auth;dur=${(performance.now() - started).toFixed(1)};desc="session check"`
      );
    });
    verifiedByRequest.set(ctx.req, verified);
  }
  return verified;
}

async function verifyUser(ctx: Context): Promise<AdminUser | null> {
  const { req } = ctx;
  const devEmail = process.env.ACCESS_DEV_EMAIL;
  if (devEmail && LOCAL_HOSTS.has(new URL(req.url).hostname)) {
    return { id: `dev:${devEmail}`, email: devEmail };
  }

  const { pathname } = new URL(req.url);
  if (pathname !== "/admin/trpc" && !pathname.startsWith("/admin/trpc/"))
    return null;
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token) return null;

  const teamDomain = process.env.ACCESS_TEAM_DOMAIN?.replace(/\/+$/, "");
  const audience = process.env.ACCESS_AUD;
  if (!teamDomain || !audience) {
    console.error(
      "Cloudflare Access is not configured: set ACCESS_TEAM_DOMAIN and ACCESS_AUD"
    );
    return null;
  }

  const verify = async (keys: JWTVerifyGetKey) => {
    const { payload } = await jwtVerify(token, keys, {
      issuer: teamDomain,
      audience,
      algorithms: ["RS256"],
    });
    return payload;
  };

  try {
    let payload;
    try {
      payload = await verify(await signingKeys(teamDomain));
    } catch (error) {
      // Access rotates its signing key every 6 weeks: a token signed with a
      // key newer than the cache triggers one refetch.
      if (!(error instanceof errors.JWKSNoMatchingKey)) throw error;
      // Reserve the refresh before I/O, including when the fetch fails.
      if (
        lastRefresh?.teamDomain === teamDomain &&
        Date.now() - lastRefresh.at < REFRESH_COOLDOWN_MS
      )
        throw error;
      lastRefresh = { teamDomain, at: Date.now() };
      payload = await verify(await signingKeys(teamDomain, true));
    }
    if (typeof payload.email !== "string" || typeof payload.sub !== "string") {
      return null;
    }
    // An optional second check after Access verification, before session alerts.
    const allowed = process.env.ADMIN_EMAILS?.trim();
    const email = payload.email.trim().toLowerCase();
    if (
      !email ||
      (allowed &&
        !allowed
          .split(",")
          .some((entry) => entry.trim().toLowerCase() === email))
    )
      return null;
    if (payload.exp !== undefined) {
      auditAdmin(
        ctx,
        {
          actor: payload.sub,
          kind: "session",
          action: "observed",
          outcome: "success",
        },
        { jwt: token, expires: payload.exp }
      );
    }
    return { id: payload.sub, email: payload.email };
  } catch (error) {
    if (error instanceof errors.JOSEError) {
      // An invalid, expired or foreign token. Log the reason, never the token.
      console.warn("Rejected Cloudflare Access token:", error.code);
      return null;
    }
    // Anything else (for example the key fetch failing) is a fault, not a
    // signed-out user.
    throw error;
  }
}

async function signingKeys(
  teamDomain: string,
  refresh = false
): Promise<JWTVerifyGetKey> {
  if (
    !refresh &&
    keyCache?.teamDomain === teamDomain &&
    Date.now() - keyCache.fetchedAt < KEYS_TTL_MS
  ) {
    return keyCache.keys;
  }
  const response = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) {
    throw new Error(`Fetching Access signing keys failed: ${response.status}`);
  }
  const keys = createLocalJWKSet((await response.json()) as JSONWebKeySet);
  keyCache = { teamDomain, fetchedAt: Date.now(), keys };
  return keys;
}
