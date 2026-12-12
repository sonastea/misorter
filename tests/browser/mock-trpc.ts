import type { Page, Route } from "@playwright/test";

type Replies = Record<string, unknown>;
type RequestInfo = { names: string[]; url: URL; route: Route };

/**
 * Mock successful public tRPC calls. By default the featured list is empty and
 * other calls return null. A callback can handle or hold the route itself by
 * returning without replies.
 */
export function mockTrpc(
  page: Page,
  replies:
    | Replies
    | ((request: RequestInfo) => Replies | void | Promise<Replies | void>) = {}
) {
  return page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const data =
      typeof replies === "function"
        ? await replies({ names, url, route })
        : replies;
    if (!data) return;

    const responses: Replies = { "listing.getFeatured": [], ...data };
    const results = names.map((name) => ({
      result: { data: { json: responses[name] ?? null } },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
}
