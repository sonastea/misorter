import { expect, test, type Page } from "@playwright/test";

async function api(page: Page, signedIn: boolean) {
  const requests: string[][] = [];
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const paths = url.pathname.split("/trpc/")[1].split(",");
    requests.push(paths);
    const results = paths.map((path) => {
      if (!signedIn && path !== "auth.getCurrentUser")
        return {
          error: {
            json: {
              message: "Not authenticated",
              code: -32001,
              data: { code: "UNAUTHORIZED", httpStatus: 401, path },
            },
          },
        };
      const json =
        path === "auth.getCurrentUser"
          ? signedIn
            ? { id: "admin" }
            : null
          : path === "listing.getAllPaginated"
            ? { listings: [], totalCount: 0 }
            : path === "activity.getRecent"
              ? { logs: [] }
              : path === "listing.featuredStatus"
                ? { cached: false }
                : null;
      return { result: { data: { json } } };
    });
    await route.fulfill({
      status: signedIn ? 200 : 207,
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
  return requests;
}

test("the dashboard loads its login check and data in one request", async ({
  page,
}) => {
  const requests = await api(page, true);
  await page.goto("/admin/dashboard");
  await expect(page.getByText("No listings yet")).toBeVisible();
  await expect(page.getByText("> no activity yet")).toBeVisible();
  // The trending refresh status came with the rest; mounting doesn't ask again.
  await expect(page.locator("#adminDashboard-trendingStatus")).toHaveText(
    "Not cached"
  );
  await page.waitForLoadState("networkidle");

  expect(requests).toEqual([
    [
      "listing.getAllPaginated",
      "activity.getRecent",
      "listing.featuredStatus",
      "auth.getCurrentUser",
    ],
  ]);
});

test("returning from Access at /admin opens the dashboard", async ({
  page,
}) => {
  await api(page, true);
  await page.goto("/admin");
  await expect(page.getByText("No listings yet")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
});

test("without a session the dashboard offers sign-in and never loops", async ({
  page,
}) => {
  const requests = await api(page, false);
  await page.goto("/admin/?filter=empty");
  await expect(
    page.getByRole("heading", { name: "Sign in required" })
  ).toBeVisible();
  // A full page load through Cloudflare Access, back to the same page.
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/admin/dashboard?filter=empty"
  );
  await expect(page).toHaveURL(/\/admin\/dashboard\?filter=empty$/);
  expect(requests).toHaveLength(1); // no automatic retry or reload
});

test("old /login links lead into the admin area", async ({ page }) => {
  await api(page, true);
  await page.goto("/login?redirect=%2Fadmin%2Fdashboard%3Ffilter%3Dvisited");
  await expect(page).toHaveURL(/\/admin\/dashboard\?filter=visited$/);
  await page.goto("/login?redirect=https%3A%2F%2Fevil.example");
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
});

test("admin pages call the API under /admin/trpc", async ({ page }) => {
  const paths: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.includes("/trpc/")) paths.push(pathname.split("/trpc/")[0]);
  });
  await api(page, true);
  await page.goto("/admin/dashboard");
  await expect(page.getByText("No listings yet")).toBeVisible();
  expect(new Set(paths)).toEqual(new Set(["/admin"]));
});

test("signing out locally goes to the home page", async ({ page }) => {
  const visited: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest())
      visited.push(new URL(request.url()).pathname);
  });
  await api(page, true);
  await page.goto("/admin/dashboard");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  // Cloudflare Access's logout only exists in production.
  expect(visited).not.toContain("/cdn-cgi/access/logout");
});

test("the dark sign-in button keeps its own text colour, not the link blue", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await api(page, false);
  await page.goto("/admin/dashboard");
  const signIn = page.getByRole("link", { name: "Sign in" });
  await expect(signIn).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(signIn).toHaveCSS("color", "rgb(255, 255, 255)");
});
