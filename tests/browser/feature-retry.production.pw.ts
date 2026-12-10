import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

type Entry = { file: string; css?: string[] };
const manifest: Record<string, Entry> = JSON.parse(
  readFileSync("dist/.vite/manifest.json", "utf8")
);

async function api(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.get"
              ? {
                  label: "source",
                  title: "Original",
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
  await page.route("https://id.twitch.tv/**", (route) =>
    route.fulfill({ status: 401, json: { status: 401 } })
  );
}

test("one feature's failed stylesheet doesn't block retrying another feature", async ({
  page,
}) => {
  await api(page);
  const [sortCss] = manifest["src/components/Sort.tsx"].css ?? [];
  const importEntry = manifest["src/components/ListImportDialog.tsx"];
  const [importCss] = importEntry.css ?? [];
  expect(sortCss).toMatch(/\.css$/);
  expect(importCss).toMatch(/\.css$/);
  // Sorting's stylesheet stays unreachable throughout.
  await page.route(`**/${sortCss}*`, (route) => route.abort("failed"));
  let importCssRequests = 0;
  await page.route(`**/${importCss}*`, (route) =>
    ++importCssRequests === 1 ? route.abort("failed") : route.continue()
  );
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await page.getByRole("button", { name: /^Start/ }).click();
  await expect(page.getByRole("alert")).toContainText("Could not load sorting");

  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Could not load import" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Retry import" }).click();
  const dialog = page.getByRole("dialog", { name: "Import list" });
  await expect(dialog).toBeVisible();
  expect(importCssRequests).toBe(2);
  // The retried link is a copy of Vite's, with its attributes intact.
  const retried = page.locator(
    `link[rel="stylesheet"][href*="${importCss}?retry="]`
  );
  await expect(retried).toHaveCount(1);
  await expect(retried).toHaveAttribute("crossorigin", "");
});
