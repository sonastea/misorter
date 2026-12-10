import { expect, test, type Page } from "@playwright/test";

/** Serves a shared list and counts its listing.get requests. */
async function api(page: Page) {
  const gets: string[] = [];
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    if (names.includes("listing.get")) gets.push(url.pathname + url.search);
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.get"
              ? {
                  label: "Ab_1-x",
                  title: "Shared",
                  items: [{ value: "Zulu" }, { value: "Alpha" }],
                }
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
  return gets;
}

const fetchPreloads = (page: Page) =>
  page.locator('link[rel="preload"][as="fetch"]');

test("a shared list's request starts before the app and is made once", async ({
  page,
}) => {
  const gets = await api(page);
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (/preload/i.test(message.text())) warnings.push(message.text());
  });
  await page.goto("/?list=Ab_1-x");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await expect(fetchPreloads(page)).toHaveCount(1);
  expect(gets).toEqual([
    `/trpc/listing.get?input=${encodeURIComponent('{"json":{"label":"Ab_1-x"}}')}`,
  ]);
  // Give an unused preload time to be reported.
  await page.waitForTimeout(3500);
  expect(gets).toHaveLength(1);
  expect(warnings).toEqual([]);
});

test("labels the router would read differently, and other pages, aren't preloaded", async ({
  page,
}) => {
  await api(page);
  for (const url of [
    "/?list=123",
    "/?list=true",
    "/?list=%22quoted%22",
    "/?list=a&list=b",
    "/admin?list=Ab_1-x",
    "/",
  ]) {
    await page.goto(url);
    await expect(fetchPreloads(page)).toHaveCount(0);
  }
});
