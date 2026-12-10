import { expect, test, type Page } from "@playwright/test";

async function api(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: { json: name === "listing.getFeatured" ? [] : null },
      },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
}

async function addItems(page: Page, values: string[]) {
  const field = page.getByLabel("Add an item to the list", { exact: true });
  for (const value of values) {
    await field.fill(value);
    await field.press("Enter");
  }
}

test("Clear list can be undone, restoring every row", async ({ page }) => {
  await api(page);
  await page.goto("/");
  await addItems(page, ["Alpha", "Bravo", "Charlie"]);
  await page.getByRole("button", { name: "Clear list", exact: true }).click();

  await expect(page.getByRole("textbox", { name: /^Edit item/ })).toHaveCount(
    0
  );
  await expect(
    page.getByRole("status").filter({ hasText: "Cleared" })
  ).toHaveText("Cleared 3 items.");
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeFocused();
  await undo.press("Enter");

  for (const [index, value] of ["Charlie", "Bravo", "Alpha"].entries())
    await expect(
      page.getByLabel(`Edit item ${index + 1}`, { exact: true })
    ).toHaveValue(value);
  await expect(
    page.getByRole("button", { name: "Clear list", exact: true })
  ).toBeFocused();
});

test("adding an item after Clear list drops the undo offer", async ({
  page,
}) => {
  await api(page);
  await page.goto("/");
  await addItems(page, ["Alpha", "Bravo"]);
  await page.getByRole("button", { name: "Clear list", exact: true }).click();
  await addItems(page, ["Delta"]);
  await expect(
    page.getByRole("button", { name: "Undo", exact: true })
  ).toHaveCount(0);
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Delta"
  );
});

test("a shared list replaces its skeleton without moving the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    if (names.includes("listing.get")) await gate;
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.get"
              ? {
                  label: "shared",
                  title: "misorter",
                  items: Array.from({ length: 12 }, (_, index) => ({
                    value: `Song ${index + 1}`,
                  })),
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
  await page.addInitScript(() => {
    const shifts: number[] = [];
    // An editor committed without its rows would be painted empty for a
    // frame on a slow phone, then pushed down by the rows (CLS).
    const emptyEditor = { seen: false };
    Object.assign(window, { shifts, emptyEditor });
    new MutationObserver(() => {
      if (
        document.querySelector(".home-actionBar:not([inert])") &&
        !document.querySelector(".home-listTable li")
      )
        emptyEditor.seen = true;
    }).observe(document, { childList: true, subtree: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
      })[])
        if (!entry.hadRecentInput) shifts.push(entry.value);
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.goto("/?list=shared");
  await expect(page.getByRole("status")).toHaveText("Loading shared list…");
  // The skeleton has the editor's layout, its status where the list tools go.
  const skeleton = await page
    .locator(".home-listTable")
    .evaluate((list) => list.getBoundingClientRect().top);
  release();
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Song 1"
  );
  expect(
    await page
      .locator(".home-listTable")
      .evaluate((list) => list.getBoundingClientRect().top)
  ).toBe(skeleton);
  await page.waitForTimeout(500);
  const total = await page.evaluate(() =>
    (window as unknown as { shifts: number[] }).shifts.reduce(
      (sum, value) => sum + value,
      0
    )
  );
  expect(total).toBeLessThan(0.01);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { emptyEditor: { seen: boolean } }).emptyEditor
          .seen
    )
  ).toBe(false);
});

test("Start ranking says what starting does, and is filled in both themes", async ({
  page,
}) => {
  await api(page);
  await page.addInitScript(() =>
    localStorage.setItem("misorter:usage-tips-dismissed:v1", "true")
  );
  await page.goto("/");
  await addItems(page, ["Alpha", "Bravo"]);
  const start = page.getByRole("button", {
    name: "Start ranking",
    exact: true,
  });
  await expect(start).toHaveAccessibleDescription(
    "Starting creates a shareable link to this list. Your choices stay on this device."
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (value) => document.documentElement.setAttribute("data-theme", value),
      theme
    );
    await expect(start).toHaveCSS("background-color", /rgb\(255, (95|127)/);
  }
});

test("first-visit tips name the actual choice buttons", async ({ page }) => {
  await api(page);
  await page.goto("/");
  const tips = page.getByRole("complementary", { name: "Quick tips" });
  await expect(tips).toContainText("then choose Start ranking.");
  await expect(tips).toContainText(
    "Use Both and No opinion (both ties) sparingly for more precise rankings."
  );
  await expect(tips).not.toContainText("Tie");
});

for (const width of [390, 1440]) {
  test(`one-line rows are slim with their text centred at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/trpc/**", async (route) => {
      const url = new URL(route.request().url());
      const names = url.pathname.split("/trpc/")[1].split(",");
      if (names.includes("listing.get")) await gate;
      const results = names.map((name) => ({
        result: {
          data: {
            json:
              name === "listing.get"
                ? {
                    label: "shared",
                    title: "misorter",
                    items: [{ value: "Item number 1" }, { value: "Two" }],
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
    await page.goto("/?list=shared");
    await expect(page.getByRole("status")).toHaveText("Loading shared list…");
    const skeletonRow = (await page
      .locator(".home-listTable li")
      .first()
      .boundingBox())!;
    release();

    const editor = page.getByLabel("Edit item 1", { exact: true });
    await expect(editor).toHaveValue("Item number 1");
    const row = page.locator(".home-listTable li").first();
    const remove = page.getByRole("button", {
      name: "Remove item 1",
      exact: true,
    });
    const rowBox = (await row.boundingBox())!;
    // The skeleton row has the loaded row's height (no shift on load).
    expect(rowBox.height).toBe(skeletonRow.height);
    expect(rowBox.height).toBeGreaterThanOrEqual(44);
    expect(rowBox.height).toBeLessThanOrEqual(52);
    const removeBox = (await remove.boundingBox())!;
    expect(removeBox.height).toBeGreaterThanOrEqual(44);
    expect(removeBox.width).toBeGreaterThanOrEqual(44);
    // The line of text and the remove button share a centre.
    const centre = (box: { y: number; height: number }) =>
      box.y + box.height / 2;
    const editorBox = (await editor.boundingBox())!;
    expect(Math.abs(centre(editorBox) - centre(removeBox))).toBeLessThan(1);
    expect(Math.abs(centre(editorBox) - centre(rowBox))).toBeLessThan(1);

    // More lines grow the row; the remove button stays by the first line.
    await editor.fill("Item number 1\nsecond line\nthird line");
    await expect
      .poll(async () => (await row.boundingBox())!.height)
      .toBeGreaterThanOrEqual(rowBox.height + 2 * 23);
    expect((await remove.boundingBox())!.y).toBeCloseTo(removeBox.y, 0);
  });
}
