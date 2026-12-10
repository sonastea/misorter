import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { advance, createSortEngine } from "../../src/utils/sort-engine";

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
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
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

  const png = page.getByRole("button", { name: "Download ranking" });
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
    // The renderer itself; its small shared constants load with the button.
    if (/results-png\.ts|html-to-image/.test(request.url()))
      requested.push(request.url());
  });
  await startSorting(page);
  for (const key of ["s", "w", "a"]) await page.keyboard.press(key);
  await expect(
    page.getByRole("table", { name: "Ranking results" })
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(requested).toEqual([]);
  const loaded = page.waitForRequest(/results-png\.ts/);
  await page.getByRole("button", { name: "Download ranking" }).hover();
  await loaded;
});

/** Choosing left every time; a finished sort for `count` items. */
function finishedDecisions(count: number) {
  const engine = createSortEngine(count);
  let decisions = "";
  while (!advance(engine, -1)) decisions += "l";
  return decisions + "l";
}

/** Opens the results of a finished ranking of `values`, titled "Big". */
async function finishedResults(page: Page, values: string[]) {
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
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("Paste list").fill(
    JSON.stringify({
      format: "misorter-list",
      version: 2,
      title: "Big",
      items: values.map((value) => ({ value })),
      progress: { decisions: finishedDecisions(values.length) },
    })
  );
  await page
    .getByRole("button", {
      name: `Import ${values.length.toLocaleString("en-US")} items`,
    })
    .click();
  await page.getByRole("button", { name: "View results", exact: true }).click();
  await expect(
    page.getByRole("table", { name: "Ranking results" })
  ).toBeVisible();
}

type Drawn = { title: string; info: string; page: number; table: number };

/** Records each export page as it is laid out for drawing. */
async function watchExportPages(page: Page) {
  await page.evaluate(() => {
    const drawn: Drawn[] = [];
    (window as unknown as { drawn: Drawn[] }).drawn = drawn;
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          if (!node.classList.contains("sort-exportPage")) continue;
          drawn.push({
            title: node.querySelector(".sort-exportTitle")?.textContent ?? "",
            info: node.querySelector(".sort-exportPageInfo")?.textContent ?? "",
            page: node.getBoundingClientRect().height,
            table: node
              .querySelector(".sort-resultsTable")!
              .getBoundingClientRect().width,
          });
        }
    }).observe(document.body, { childList: true, subtree: true });
  });
  return () =>
    page.evaluate(() => (window as unknown as { drawn: Drawn[] }).drawn);
}

/** Each PNG in a stored ZIP, as [width, height]. */
async function zipImageSizes(path: string) {
  const zip = await readFile(path);
  const end = zip.length - 22;
  const count = zip.readUInt16LE(end + 10);
  const sizes: [number, number][] = [];
  let at = zip.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    const data = offset + 30 + zip.readUInt16LE(offset + 26);
    const image = zip.subarray(data, data + size);
    sizes.push([image.readUInt32BE(16), image.readUInt32BE(20)]);
    at += 46 + nameLength;
  }
  return sizes;
}

test("an item taller than a page continues on the next instead of shrinking", async ({
  page,
}) => {
  // 2,000 characters on 1,000 lines: about 25,000 px of text.
  const tall = "x\n".repeat(999) + "x!";
  await finishedResults(page, ["Short", tall, "Last"]);
  const drawn = await watchExportPages(page);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download ranking" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  const sizes = await zipImageSizes((await file.path())!);
  expect(sizes.length).toBeGreaterThanOrEqual(5);
  for (const [width, height] of sizes) {
    expect(width).toBe(1344);
    expect(height).toBeLessThanOrEqual(8000);
  }
  const pages = (await drawn()).slice(-sizes.length);
  pages.forEach(({ info, page }, index) => {
    expect(page).toBeLessThanOrEqual(4000);
    expect(info).toContain(`Page ${index + 1} of ${sizes.length}`);
  });
});

for (const width of [390, 1280]) {
  test(`exports are the same width on a ${width}px screen, titled and numbered`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const values = Array.from({ length: 150 }, (_, i) => `Item ${i + 1}`);
    await finishedResults(page, values);
    const drawn = await watchExportPages(page);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download ranking" }).click();
    const sizes = await zipImageSizes((await (await download).path())!);
    expect(sizes).toHaveLength(2);
    for (const [imageWidth] of sizes) expect(imageWidth).toBe(1344);
    const pages = (await drawn()).slice(-2);
    for (const [index, { title, info, table }] of pages.entries()) {
      expect(title).toBe("Big");
      expect(info).toMatch(new RegExp(`^Page ${index + 1} of 2 · `));
      // The table spans the page (42rem less 1rem padding each side).
      expect(table).toBeGreaterThanOrEqual(640);
    }
  });
}

test("hiding and reopening the ranking doesn't let a second export start", async ({
  page,
}) => {
  const values = Array.from({ length: 300 }, (_, i) => `Item ${i + 1}`);
  await finishedResults(page, values);
  let downloads = 0;
  page.on("download", () => downloads++);
  // Hold the export's font fetch, so the job is still running while the
  // ranking is hidden and reopened.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/fonts/**", async (route) => {
    await held;
    await route.continue();
  });
  const png = page.getByRole("button", { name: "Download ranking" });
  await png.click();
  await expect(png).toHaveAttribute("aria-busy", "true");
  await page.getByRole("button", { name: "Hide ranking" }).click();
  // Download stays in reach, still the same busy job.
  await expect(png).toHaveAttribute("aria-busy", "true");
  await page.getByRole("button", { name: "Show ranking" }).click();
  await expect(png).toHaveAttribute("aria-busy", "true");
  // A press while it runs (aria-disabled, so forced) doesn't start another.
  await png.click({ force: true });
  const download = page.waitForEvent("download");
  release();
  await download;
  await expect(png).not.toHaveAttribute("aria-busy", "true");
  await page.waitForLoadState("networkidle");
  expect(downloads).toBe(1);
});

test("taking back the final choice cancels a running export", async ({
  page,
}) => {
  const values = Array.from({ length: 300 }, (_, i) => `Item ${i + 1}`);
  await finishedResults(page, values);
  let downloads = 0;
  page.on("download", () => downloads++);
  // Hold the export's font fetch, so the job is still running at the undo.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/fonts/**", async (route) => {
    await held;
    await route.continue();
  });
  const png = page.getByRole("button", { name: "Download ranking" });
  await png.click();
  await expect(png).toHaveAttribute("aria-busy", "true");
  await page.getByRole("button", { name: "Undo last choice" }).click();
  await expect(png).toHaveCount(0);
  release();
  await page.getByRole("button", { name: "Redo choice" }).click();
  // The cancelled job downloads nothing; a new one downloads once.
  const download = page.waitForEvent("download");
  await png.click();
  await download;
  await expect(png).not.toHaveAttribute("aria-busy", "true");
  await page.waitForLoadState("networkidle");
  expect(downloads).toBe(1);
});
