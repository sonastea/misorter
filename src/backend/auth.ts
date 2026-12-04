import { createServerClient } from "@supabase/ssr";
import type { Context } from "@/backend/context";
import {
  parseCookieHeader,
  serializeSetCookie,
  type CookieToSet,
} from "@/utils/cookie-headers";
import { readSupabaseConfig, type SupabaseConfig } from "@/utils/env";

let config: SupabaseConfig | undefined;

export async function getVerifiedUser(
  ctx: Pick<Context, "req" | "resHeaders">
) {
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
      });
    }
    return null;
  }

  return user;
}
