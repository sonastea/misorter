import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const items = ["Alpha", "Beta", "Gamma", "Delta"];

async function startSorting(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.create"
              ? { label: "export", title: "Export", items: [] }
              : name === "listing.getFeatured"
                ? []
                : null,
        },
      },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
  await page.addInitScript(() =>
    localStorage.setItem("misorter:sort-shortcut-tips-dismissed:v1", "true")
  );
  await page.goto("/");
  const add = page.getByRole("textbox", { name: "Add an item to the list" });
  for (const item of items) {
    await add.fill(item);
    await add.press("Enter");
  }
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.locator(".sort-gridHeader")).toBeFocused();
}

test("losing the connection before the last choice keeps the results, and export retries", async ({
  page,
  context,
}) => {
  await startSorting(page);
  await page.keyboard.press("s");
  await page.keyboard.press("w");
  await context.setOffline(true);
  await page.keyboard.press("a");

  const table = page.getByRole("table", { name: "Ranking results" });
  await expect(table.getByRole("row")).toHaveCount(5);
  await expect(page.getByText("Something went wrong")).toHaveCount(0);

  const png = page.getByRole("button", { name: "Download as png" });
  await png.click();
  await expect(page.locator(".sort-exportStatus")).toHaveText(
    "Couldn’t load the image export. Check your connection and try again."
  );
  await expect(table).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Export input list" })
  ).toBeVisible();

  await context.setOffline(false);
  const download = page.waitForEvent("download");
  await png.click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^misorter-results-.+\.png$/);
  const image = await readFile(await file.path());
  expect(image.subarray(1, 4).toString()).toBe("PNG");
  await expect(page.locator(".sort-exportStatus")).toHaveText("");
});

test("the image renderer loads only once export is in reach", async ({
  page,
}) => {
  const requested: string[] = [];
  page.on("request", (request) => {
    if (/results-png|html-to-image/.test(request.url()))
      requested.push(request.url());
  });
  await startSorting(page);
  for (const key of ["s", "w", "a"]) await page.keyboard.press(key);
  await expect(
    page.getByRole("table", { name: "Ranking results" })
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(requested).toEqual([]);
  const loaded = page.waitForRequest(/results-png/);
  await page.getByRole("button", { name: "Download as png" }).hover();
  await loaded;
});
