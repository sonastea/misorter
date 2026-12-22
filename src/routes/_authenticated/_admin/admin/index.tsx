import { createFileRoute, redirect } from "@tanstack/react-router";

// Cloudflare Access can return users to the application's base path.
export const Route = createFileRoute("/_authenticated/_admin/admin/")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/dashboard", search: true, replace: true });
  },
});
