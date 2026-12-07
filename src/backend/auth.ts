import { createServerClient } from "@supabase/ssr";
import type { Context } from "@/backend/context";
import {
  parseCookieHeader,
  serializeSetCookie,
  type CookieToSet,
} from "@/utils/cookie-headers";
import { readSupabaseConfig, type SupabaseConfig } from "@/utils/env";

let config: SupabaseConfig | undefined;

type VerifiedUser = Awaited<ReturnType<typeof verifyUser>>;

// tRPC batches several procedures into one HTTP request, each of which checks
// the session. Keyed by the request, every procedure in a batch shares one
// Supabase getUser() call; entries are dropped with the request.
const verifiedByRequest = new WeakMap<Request, Promise<VerifiedUser>>();

/**
 * Verifies the session with Supabase `auth.getUser()` (never trusting the
 * cookie alone), at most once per HTTP request.
 */
export function getVerifiedUser(
  ctx: Pick<Context, "req" | "resHeaders">
): Promise<VerifiedUser> {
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

async function verifyUser(ctx: Pick<Context, "req" | "resHeaders">) {
  const cookieHeader = ctx.req.headers.get("cookie") ?? "";
  if (!cookieHeader) return null;
  config ??= readSupabaseConfig(process.env);
  const supabase = createServerClient(config.url, config.anonKey, {
    cookies: {
      getAll: () => parseCookieHeader(cookieHeader),
      setAll: (cookies: CookieToSet[]) => {
        for (const cookie of cookies)
          ctx.resHeaders.append("set-cookie", serializeSetCookie(cookie));
      },
    },
  });
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    // Cookies were sent but did not yield a user. Log why (names only, never
    // cookie values or tokens) so auth failures are diagnosable in Workers logs.
    const cookieNames = parseCookieHeader(cookieHeader)
      .map(({ name }) => name)
      .filter((name) => name.startsWith("sb-"));
    if (cookieNames.length > 0) {
      console.warn("getVerifiedUser: session cookie present but no user", {
        cookieNames,
        errorName: error?.name,
        errorStatus: error?.status,
        errorMessage: error?.message,
        session: describeSessionCookie(parseCookieHeader(cookieHeader)),
        // The cookie name the server client reads is derived from this host;
        // it must match the browser's cookie name. The host is public.
        supabaseHost: safeHostname(config.url),
        expectedCookieName: `sb-${safeHostname(config.url)?.split(".")[0]}-auth-token`,
        // Set when the Supabase client cleared or rotated the cookie.
        setCookieNames: ctx.resHeaders
          .getSetCookie()
          .map((header) => header.slice(0, header.indexOf("="))),
      });
    }
    return null;
  }

  return user;
}

function safeHostname(url: string): string | undefined {
  try {
    return new URL(url.trim()).hostname;
  } catch {
    return undefined;
  }
}

function decodeBase64Url(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return new TextDecoder().decode(
    Uint8Array.from(binary, (char) => char.charCodeAt(0))
  );
}

/**
 * Describes the shape of the Supabase session cookie for diagnostics without
 * exposing secrets: lengths, field names, expiry and token issuer only. Never
 * returns cookie values, tokens or user identifiers.
 */
function describeSessionCookie(cookies: { name: string; value: string }[]) {
  const parts = cookies
    .filter(({ name }) => /^sb-[^-]+-auth-token(\.\d+)?$/.test(name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const raw = parts.map(({ value }) => value).join("");
  const shape: Record<string, unknown> = {
    chunks: parts.length,
    length: raw.length,
    base64Prefix: raw.startsWith("base64-"),
  };

  try {
    const json = raw.startsWith("base64-")
      ? decodeBase64Url(raw.slice("base64-".length))
      : raw;
    const session = JSON.parse(json) as Record<string, unknown>;
    shape.fields = Object.keys(session);
    if (typeof session.expires_at === "number") {
      shape.expiresInSeconds =
        session.expires_at - Math.floor(Date.now() / 1000);
    }
    if (typeof session.access_token === "string") {
      const payload = JSON.parse(
        decodeBase64Url(session.access_token.split(".")[1] ?? "")
      ) as Record<string, unknown>;
      shape.tokenIssuer = payload.iss;
      shape.tokenHasSessionId = typeof payload.session_id === "string";
      if (typeof payload.exp === "number") {
        shape.tokenExpiresInSeconds =
          payload.exp - Math.floor(Date.now() / 1000);
      }
    }
  } catch (parseError) {
    shape.parseError =
      parseError instanceof Error ? parseError.name : "unknown";
  }

  return shape;
}
