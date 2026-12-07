import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

type LoginSearch = {
  redirect?: string;
};

/** Only same-site paths, so the redirect can't send anyone elsewhere. */
function getSafeRedirect(path: string | undefined): string {
  if (!path || !path.startsWith("/") || path.startsWith("//")) {
    return "/admin/dashboard";
  }
  return path;
}

/**
 * Admin sign-in is handled by Cloudflare Access in front of /admin. This
 * route keeps old /login links working: a full page load into the admin area
 * lets Access show its login screen.
 */
export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { redirect } = Route.useSearch();
  const target = getSafeRedirect(redirect);

  useEffect(() => {
    window.location.replace(target);
  }, [target]);

  return null;
}
