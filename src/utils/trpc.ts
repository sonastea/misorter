import { QueryClient } from "@tanstack/react-query";
import {
  createTRPCClient,
  httpBatchLink,
  httpLink,
  loggerLink,
  splitLink,
} from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import type { AppRouter } from "@router/_app";
import superjson from "superjson";
import { MAX_BATCH_SIZE } from "@/utils/trpc-limits";

function getUrl(path: "/trpc" | "/admin/trpc" = "/trpc") {
  const base = (() => {
    if (import.meta.env.VITE_API_URL) {
      return `https://${import.meta.env.VITE_API_URL}`;
    }

    if (typeof window !== "undefined") return "";

    return "http://localhost:8787";
  })();

  return `${base}${path}`;
}

/**
 * Admin pages call the API under /admin/trpc, which Cloudflare Access
 * protects, so their requests carry the Access token (same router, see
 * src/server/server.ts). Everything else uses the public /trpc.
 */
const onAdminPage = () =>
  typeof window !== "undefined" &&
  window.location.pathname.startsWith("/admin");

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000,
    },
  },
});

const trpcClient = createTRPCClient<AppRouter>({
  links: [
    loggerLink({
      enabled: (opts) =>
        import.meta.env.MODE === "development" ||
        (opts.direction === "down" && opts.result instanceof Error),
    }),
    splitLink({
      condition: () => onAdminPage(),
      true: httpBatchLink({
        maxItems: MAX_BATCH_SIZE,
        transformer: superjson,
        url: getUrl("/admin/trpc"),
      }),
      false: splitLink({
        // Not held back by a batch: a shared list, and the notice, which
        // shifts the page if it renders late.
        condition: (op) =>
          op.path === "listing.get" || op.path === "notice.getActive",
        true: httpLink({
          transformer: superjson,
          url: getUrl(),
        }),
        false: httpBatchLink({
          maxItems: MAX_BATCH_SIZE,
          transformer: superjson,
          url: getUrl(),
        }),
      }),
    }),
  ],
});

export const trpc = createTRPCOptionsProxy<AppRouter>({
  client: trpcClient,
  queryClient,
});
