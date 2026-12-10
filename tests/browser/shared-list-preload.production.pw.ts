import { expect, test, type Page } from "@playwright/test";

// Valid labels: 16 characters from the label alphabet. The digit-only one is
// what TanStack Router's default search parsing turned into a number.
const LABEL = "Ab1x000000000000";
const DIGITS = "1234567890123456";

/** Serves a shared list and counts its listing.get requests. */
async function api(page: Page) {
  const gets: string[] = [];
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    if (names.includes("listing.get")) gets.push(url.pathname + url.search);
    const input = url.searchParams.get("input");
    const label =
      input && (JSON.parse(input) as { json?: { label?: string } }).json?.label;
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.get"
              ? {
                  label,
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

for (const [name, query, label] of [
  ["a shared list's", LABEL, LABEL],
  ["a digit-only label's", DIGITS, DIGITS],
  // As links written by the router's default serializer quote it.
  ["a quoted label's", encodeURIComponent(`"${DIGITS}"`), DIGITS],
]) {
  test(`${name} request starts before the app and is made once`, async ({
    page,
  }) => {
    const gets = await api(page);
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (/preload/i.test(message.text())) warnings.push(message.text());
    });
    await page.goto(`/?list=${query}`);
    await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
      "Zulu"
    );
    await expect(fetchPreloads(page)).toHaveCount(1);
    expect(gets).toEqual([
      `/trpc/listing.get?input=${encodeURIComponent(JSON.stringify({ json: { label } }))}`,
    ]);
    // Give an unused preload time to be reported.
    await page.waitForTimeout(3500);
    expect(gets).toHaveLength(1);
    expect(warnings).toEqual([]);
  });
}

test("repeated or empty labels, and other pages, aren't preloaded", async ({
  page,
}) => {
  await api(page);
  for (const url of [
    "/?list=",
    "/?list=a&list=b",
    `/admin?list=${LABEL}`,
    "/",
  ]) {
    await page.goto(url);
    await expect(fetchPreloads(page)).toHaveCount(0);
  }
});
