import { expect, test, type Page } from "@playwright/test";

const source = {
  label: "source",
  title: "Original",
  items: ["Alpha", "Beta", "Gamma", "Delta"].map((value) => ({ value })),
};

async function startSharedList(page: Page, list = source) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.get"
              ? list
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
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    list.items[0].value
  );
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  await expect(header(page)).toBeFocused();
}

const header = (page: Page) => page.locator(".sort-gridHeader");
const panel = (page: Page) =>
  page.getByRole("region", { name: "Sort history" });
const historyToggle = (page: Page) =>
  page.getByRole("button", { name: "History" });
const redo = (page: Page) => page.getByRole("button", { name: "Redo choice" });
const step = (page: Page, n: number) =>
  panel(page).getByRole("button", { name: new RegExp(`^Battle ${n}:`) });

test("history lists each battle with the pick", async ({ page }) => {
  await startSharedList(page);
  await page.keyboard.press("d");
  await page.keyboard.press("w");
  await expect(header(page)).toContainText("Battle #3");

  await historyToggle(page).click();
  await expect(historyToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(panel(page)).toContainText("2 battles · 1 tie");
  await expect(step(page, 1)).toHaveAccessibleName(
    "Battle 1: Gamma versus Delta. You picked Delta. Go back to this battle."
  );
  await expect(step(page, 2)).toHaveAccessibleName(
    "Battle 2: Alpha versus Beta. You liked both. Go back to this battle."
  );
  await expect(step(page, 1).locator("[data-picked]")).toHaveText("Delta");
  await expect(step(page, 2).locator(".sort-historyVerdict")).toHaveText(
    "Both"
  );

  // New choices appear as they're made; H toggles the panel.
  await page.keyboard.press("s");
  await expect(step(page, 3)).toContainText("No opinion");
  await page.keyboard.press("h");
  await expect(panel(page)).toHaveCount(0);
  await page.keyboard.press("h");
  await expect(panel(page)).toBeVisible();
});

test("going back keeps later battles to redo until a new choice", async ({
  page,
}) => {
  await startSharedList(page);
  await page.keyboard.press("d");
  await page.keyboard.press("a");
  await expect(header(page)).toContainText("Battle #3");
  const third = await header(page).textContent();
  await page.keyboard.press("a");
  await expect(header(page)).toContainText("Battle #4");
  await expect(redo(page)).toHaveAttribute("aria-disabled", "true");

  await historyToggle(page).click();
  await step(page, 1).click();
  await expect(header(page)).toContainText("Battle #1");
  await expect(header(page)).toContainText("Gamma versus Delta");
  await expect(panel(page)).toContainText("0 battles · 3 to redo");
  await expect(step(page, 1)).toHaveAccessibleName(
    /Redo through this battle\.$/
  );
  await expect(redo(page)).toHaveAttribute("aria-disabled", "false");

  // The first row after "now" redoes its own choice.
  await step(page, 1).click();
  await expect(header(page)).toContainText("Battle #2");
  await expect(panel(page)).toContainText("1 battle · 2 to redo");
  await page.keyboard.press("z");
  await expect(header(page)).toContainText("Battle #1");

  // Redo walks forward; choosing a later row redoes through it.
  await page.keyboard.press("r");
  await expect(header(page)).toContainText("Battle #2");
  await step(page, 2).click();
  await expect(header(page)).toHaveText(third!);
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  await expect(header(page)).toContainText("Battle #4");
  await expect(redo(page)).toHaveAttribute("aria-disabled", "true");

  // Repeating the same pick keeps the rest of the line.
  await step(page, 1).click();
  await page.keyboard.press("ArrowRight");
  await expect(panel(page)).toContainText("1 battle · 2 to redo");

  // A different pick replaces it.
  await page.keyboard.press("ArrowRight");
  await expect(panel(page)).toContainText("2 battles");
  await expect(panel(page)).not.toContainText("to redo");
  await expect(redo(page)).toHaveAttribute("aria-disabled", "true");
});

test("a finished ranking can be reviewed and revisited", async ({ page }) => {
  await startSharedList(page);
  for (const key of ["s", "w", "a"]) await page.keyboard.press(key);
  const table = page.getByRole("table", { name: "Ranking results" });
  const cells = ["1", "Alpha", "1", "Beta", "2", "Gamma", "2", "Delta"];
  await expect(table.getByRole("cell")).toHaveText(cells);

  await historyToggle(page).click();
  await expect(panel(page)).toContainText("3 battles · 2 ties");
  await expect(panel(page).getByRole("listitem").last()).toHaveText("Finished");

  await step(page, 2).click();
  await expect(table).toHaveCount(0);
  await expect(header(page)).toContainText("Battle #2");
  await expect(step(page, 2)).toBeFocused();

  // Redoing to the end brings the same results back.
  await redo(page).click();
  await redo(page).click();
  await expect(table.getByRole("cell")).toHaveText(cells);
});

test("redo steps survive a reload", async ({ page }) => {
  await startSharedList(page);
  await page.keyboard.press("a");
  await page.keyboard.press("d");
  await page.keyboard.press("z");
  await page.keyboard.press("z");
  await expect(header(page)).toContainText("Battle #1");

  await page.reload();
  // Nothing applied, but the redo line is still progress worth offering.
  await expect(page.getByText("In progress: Battle #1")).toBeVisible();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(header(page)).toBeFocused();
  await expect(redo(page)).toHaveAttribute("aria-disabled", "false");
  await page.keyboard.press("Shift+Z");
  await page.keyboard.press("Shift+Z");
  await expect(header(page)).toContainText("Battle #3");
});

test("long histories show 100 battles either side of now", async ({ page }) => {
  // 40 items take well over 100 battles.
  const items = Array.from({ length: 40 }, (_, i) => ({ value: `Item ${i}` }));
  await startSharedList(page, { ...source, items });
  for (let i = 0; i < 120; i++) await page.keyboard.press(i % 3 ? "a" : "d");
  await expect(header(page)).toContainText("Battle #121");

  await historyToggle(page).click();
  const earlier = page.getByRole("button", { name: "Show earlier battles" });
  await expect(step(page, 20)).toHaveCount(0);
  await expect(step(page, 21)).toBeVisible();
  await expect(step(page, 120)).toBeVisible();
  await earlier.click();
  await expect(step(page, 1)).toBeVisible();
  await expect(earlier).toHaveCount(0);

  // From the start, later battles page the same way.
  await step(page, 1).click();
  await expect(header(page)).toContainText("Battle #1");
  const later = page.getByRole("button", { name: "Show later battles" });
  await expect(step(page, 100)).toBeVisible();
  await expect(step(page, 101)).toHaveCount(0);
  await later.click();
  await expect(step(page, 120)).toBeVisible();
});

test("a resumed sort lists its earlier battles and branches correctly", async ({
  page,
}) => {
  await startSharedList(page);
  await page.keyboard.press("d");
  await page.keyboard.press("w");
  await expect(header(page)).toContainText("Battle #3");
  await page.reload();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(header(page)).toBeFocused();

  // Chosen while history is closed, then read back from the saved log.
  await page.keyboard.press("z");
  await expect(header(page)).toContainText("Battle #2");
  await page.keyboard.press("h");
  await expect(panel(page)).toContainText("1 battle · 1 to redo");
  await expect(step(page, 1)).toHaveAccessibleName(
    "Battle 1: Gamma versus Delta. You picked Delta. Go back to this battle."
  );
  await expect(step(page, 2)).toHaveAccessibleName(
    "Battle 2: Alpha versus Beta. You liked both. Redo through this battle."
  );

  // A different pick replaces the redo line with the new battle.
  await page.keyboard.press("a");
  await expect(panel(page)).toContainText("2 battles");
  await expect(panel(page)).not.toContainText("to redo");
  await expect(step(page, 2)).toHaveAccessibleName(
    "Battle 2: Alpha versus Beta. You picked Alpha. Go back to this battle."
  );
  await expect(step(page, 3)).toHaveCount(0);
  await page.keyboard.press("s");
  await expect(step(page, 3)).toHaveAccessibleName(
    /^Battle 3: .+ No opinion\./
  );
});

test("expanding a long history keeps at most 300 battles mounted", async ({
  page,
}) => {
  const items = Array.from({ length: 80 }, (_, i) => ({ value: `Item ${i}` }));
  await startSharedList(page, { ...source, items });
  for (let i = 0; i < 330; i++) await page.keyboard.press(i % 3 ? "a" : "d");
  await expect(header(page)).toContainText("Battle #331");

  await historyToggle(page).click();
  const steps = panel(page).getByRole("button", { name: /^Battle \d+:/ });
  const earlier = page.getByRole("button", { name: "Show earlier battles" });
  const later = page.getByRole("button", { name: "Show later battles" });
  await expect(steps).toHaveCount(100);
  await earlier.click();
  await earlier.click();
  await expect(steps).toHaveCount(300);
  await expect(step(page, 31)).toBeVisible();
  // Further back, the latest battles give way.
  await earlier.click();
  await expect(steps).toHaveCount(230);
  await expect(step(page, 1)).toBeVisible();
  await expect(step(page, 231)).toHaveCount(0);
  await expect(earlier).toHaveCount(0);
  await expect(panel(page).locator("[aria-current=step]")).toHaveCount(0);
  await later.click();
  await expect(later).toHaveCount(0);
  await expect(steps).toHaveCount(300);
  await expect(step(page, 330)).toBeVisible();
  await expect(panel(page).locator("[aria-current=step]")).toHaveText("Now");
});

for (const theme of ["light", "dark"]) {
  test(`every history row's text keeps 4.5:1 contrast (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript((theme) => {
      localStorage.setItem("theme", theme);
    }, theme);
    await startSharedList(page);
    for (const key of ["d", "w", "a"]) await page.keyboard.press(key);
    await page.keyboard.press("z");
    await page.keyboard.press("z");
    await historyToggle(page).click();
    await expect(panel(page)).toContainText("2 to redo");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    const ratios = await panel(page)
      .locator(".sort-historyStep span")
      .evaluateAll((spans) => {
        const parse = (color: string) =>
          (color.match(/[\d.]+/g) ?? []).map(Number);
        const luminance = ([r, g, b]: number[]) => {
          const [R, G, B] = [r, g, b].map((v) => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * R + 0.7152 * G + 0.0722 * B;
        };
        const background = (element: Element) => {
          for (let e: Element | null = element; e; e = e.parentElement) {
            const [r, g, b, a = 1] = parse(getComputedStyle(e).backgroundColor);
            if (a > 0) return [r, g, b];
          }
          return [255, 255, 255];
        };
        return spans
          .filter((span) => span.textContent?.trim())
          .map((span) => {
            let opacity = 1;
            for (let e: Element | null = span; e; e = e.parentElement)
              opacity *= Number(getComputedStyle(e).opacity);
            const bg = background(span);
            const [r, g, b, a = 1] = parse(getComputedStyle(span).color);
            const alpha = a * opacity;
            const fg = [r, g, b].map((v, i) => v * alpha + bg[i] * (1 - alpha));
            const [l1, l2] = [luminance(fg), luminance(bg)].sort(
              (x, y) => y - x
            );
            return {
              text: span.textContent,
              ratio: (l1 + 0.05) / (l2 + 0.05),
            };
          });
      });
    expect(ratios.length).toBeGreaterThan(6);
    for (const { text, ratio } of ratios) {
      expect(ratio, `${text}`).toBeGreaterThanOrEqual(4.5);
    }
  });
}
