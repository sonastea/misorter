import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { advance, createSortEngine } from "../../src/utils/sort-engine";

const values = (count: number) =>
  Array.from({ length: count }, (_, index) => `Item ${index + 1}`);

async function api(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.create"
              ? { label: "big", title: "Big", items: [] }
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
}

/** Choosing left every time; a finished sort for `count` items. */
function finishedDecisions(count: number) {
  const engine = createSortEngine(count);
  let decisions = "";
  while (!advance(engine, -1)) decisions += "l";
  return decisions + "l";
}

async function importList(page: Page, items: string[], decisions?: string) {
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("Paste list").fill(
    JSON.stringify({
      format: "misorter-list",
      version: decisions ? 2 : 1,
      title: "Big",
      items: items.map((value) => ({ value })),
      ...(decisions && { progress: { decisions } }),
    })
  );
  await page
    .getByRole("button", { name: `Import ${items.length} items` })
    .click();
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test("the editor pages long lists and keeps focus, edits and actions in reach", async ({
  page,
}) => {
  await api(page);
  await page.goto("/");
  await importList(page, values(120));

  const editors = page.getByRole("textbox", { name: /^Edit item \d+$/ });
  const pager = page.getByRole("navigation", { name: "Pages of items" });
  const status = pager.getByRole("status");
  await expect(editors).toHaveCount(50);
  await expect(status).toHaveText("1–50 of 120");
  await expect(button(page, "Start ranking")).toBeVisible();
  await expect(button(page, "Clear list")).toBeVisible();

  await pager.getByRole("button", { name: "Next items" }).click();
  await expect(page.getByLabel("Edit item 51", { exact: true })).toHaveValue(
    "Item 51"
  );
  const next = pager.getByRole("button", { name: "Next items" });
  await next.click();
  await expect(status).toHaveText("101–120 of 120");
  await expect(editors).toHaveCount(20);
  // The last page keeps its button focusable, so focus isn't lost.
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await next.press("Enter");
  await expect(next).toBeFocused();
  await expect(status).toHaveText("101–120 of 120");

  const editor = page.getByLabel("Edit item 101", { exact: true });
  await editor.focus();
  await editor.evaluate((element: HTMLTextAreaElement) =>
    element.setSelectionRange(element.value.length, element.value.length)
  );
  await editor.pressSequentially("!");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("Item 101!");

  // Removing every row on the last page moves to the one before it.
  for (let removed = 0; removed < 20; removed++) {
    await button(page, "Remove item 101").click();
  }
  await expect(status).toHaveText("51–100 of 100");
  await expect(button(page, "Remove item 100")).toBeFocused();

  // New items go first, and the editor shows them.
  const add = page.getByRole("textbox", { name: "Add an item to the list" });
  await add.fill("Newest");
  await add.press("Enter");
  await expect(status).toHaveText("1–50 of 101");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Newest"
  );
});

test("results page through the full ranking and keep the page when reopened", async ({
  page,
}) => {
  await api(page);
  await page.goto("/");
  const items = values(250);
  await importList(page, items, finishedDecisions(items.length));
  await button(page, "View results").click();

  const table = page.getByRole("table", { name: "Ranking results" });
  const pager = page.getByRole("navigation", { name: "Pages of results" });
  await expect(table.getByRole("row")).toHaveCount(101);
  await expect(pager.getByRole("status")).toHaveText("1–100 of 250");
  await pager.getByRole("button", { name: "Next results" }).click();
  await expect(table.getByRole("row").nth(1)).toHaveText("101Item 101");

  // Collapsing and reopening from the keyboard keeps the page.
  const toggle = page.getByRole("button", { name: /^(Hide|Show) ranking$/ });
  const controls = await toggle.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveText("Show ranking");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  await expect(table).toHaveCount(0);
  await expect(pager).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(toggle).toHaveText("Hide ranking");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveAttribute("aria-controls", controls!);
  await expect(toggle).toBeFocused();
  await expect(pager.getByRole("status")).toHaveText("101–200 of 250");
  await expect(table.getByRole("row").nth(1)).toHaveText("101Item 101");

  // A long ranking says up front that it saves a ZIP.
  await expect(button(page, "Download ranking")).toHaveAccessibleDescription(
    "Saves a ZIP file of PNG images, up to 100 items each."
  );
});

test("long rankings export bounded PNG pages in one ZIP, one job at a time", async ({
  page,
}) => {
  await api(page);
  await page.goto("/");
  const items = values(250);
  await importList(page, items, finishedDecisions(items.length));
  await button(page, "View results").click();

  let downloads = 0;
  page.on("download", () => downloads++);
  const download = page.waitForEvent("download");
  const png = button(page, "Download ranking");
  await page.locator(".sort-exportStatus").waitFor({ state: "attached" });
  // Progress can be brief; record every status it announces.
  await page.evaluate(() => {
    const status = document.querySelector(".sort-exportStatus")!;
    const seen: string[] = [];
    (window as unknown as { statuses: string[] }).statuses = seen;
    new MutationObserver(() => seen.push(status.textContent ?? "")).observe(
      status,
      { childList: true, characterData: true, subtree: true }
    );
  });
  // A second press while the first export runs doesn't start another.
  await png.evaluate((element: HTMLElement) => {
    element.click();
    element.click();
  });
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^misorter-results-.+\.zip$/);
  await expect(png).not.toHaveAttribute("aria-busy", "true");
  expect(downloads).toBe(1);
  const statuses = await page.evaluate(
    () => (window as unknown as { statuses: string[] }).statuses
  );
  expect(statuses).toContain("Preparing image… 0%");
  expect(statuses[statuses.length - 1]).toBe("");

  const zip = await readFile(await file.path());
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  expect(count).toBeGreaterThanOrEqual(3);
  let at = zip.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    expect(name).toMatch(/^misorter-results-page-\d+\.png$/);
    const data = offset + 30 + zip.readUInt16LE(offset + 26);
    const image = zip.subarray(data, data + size);
    expect(image.subarray(1, 4).toString()).toBe("PNG");
    // Readable width, and well under browser canvas limits in height.
    expect(image.readUInt32BE(16)).toBeGreaterThan(1000);
    expect(image.readUInt32BE(20)).toBeLessThanOrEqual(8200);
    at += 46 + nameLength;
  }
});

test("a short ranking still downloads as a single PNG", async ({ page }) => {
  await api(page);
  await page.goto("/");
  const items = values(5);
  await importList(page, items, finishedDecisions(items.length));
  await button(page, "View results").click();
  await expect(
    page.getByRole("navigation", { name: "Pages of results" })
  ).toHaveCount(0);
  const download = page.waitForEvent("download");
  await button(page, "Download ranking").click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^misorter-results-.+\.png$/);
  const image = await readFile(await file.path());
  expect(image.subarray(1, 4).toString()).toBe("PNG");
});

test("on a phone, paging and Start stay on screen and Next shows the new page's first row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await api(page);
  await page.goto("/");
  await importList(page, values(320));

  const pager = page.getByRole("navigation", { name: "Pages of items" });
  const start = button(page, "Start ranking");
  // Deep in the first page, the action bar is still in reach.
  await page.getByLabel("Edit item 30", { exact: true }).focus();
  await expect(start).toBeInViewport();
  await expect(pager).toBeInViewport();
  // A focused row is scrolled clear of the bar, never under it.
  const covered = await page.evaluate(() => {
    const row = document.activeElement!.getBoundingClientRect();
    const bar = document
      .querySelector(".home-actionBar")!
      .getBoundingClientRect();
    return row.bottom > bar.top;
  });
  expect(covered).toBe(false);

  const next = pager.getByRole("button", { name: "Next items" });
  await next.focus();
  await next.press("Enter");
  await expect(pager.getByRole("status")).toHaveText("51–100 of 320");
  await expect(next).toBeFocused();
  await expect(
    page.getByLabel("Edit item 51", { exact: true })
  ).toBeInViewport();

  // More than five pages adds a page picker.
  await pager.getByLabel("Go to items").selectOption({ label: "301–320" });
  await expect(pager.getByRole("status")).toHaveText("301–320 of 320");
  await expect(page.getByLabel("Edit item 301", { exact: true })).toHaveValue(
    "Item 301"
  );
  await expect(start).toBeInViewport();
});
