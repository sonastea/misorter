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

  expect(requests).toEqual([
    ["listing.getAllPaginated", "activity.getRecent", "auth.getCurrentUser"],
  ]);
});

test("signed-out visitors are still sent to the login page", async ({
  page,
}) => {
  await api(page, false);
  await page.goto("/admin/dashboard");
  await expect(page).toHaveURL(/\/login\?redirect=%2Fadmin%2Fdashboard/);
});
