import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { sortProgressKey } from "../../src/utils/sort-progress";

const source = {
  label: "source",
  title: "Original",
  items: ["Alpha", "Beta", "Gamma", "Delta"].map((value) => ({ value })),
};

/** Opens the shared list, so a reload brings back the same items. */
async function openSharedList(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            // An imported list is new, so Start or Resume creates a link.
            name === "listing.get" || name === "listing.create"
              ? source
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
  // Keep the keyboard tips callout out of these tests.
  await page.addInitScript(() =>
    localStorage.setItem("misorter:sort-shortcut-tips-dismissed:v1", "true")
  );
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Alpha"
  );
}

const header = (page: Page) => page.locator(".sort-gridHeader");
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

/** Starts (or resumes) and waits for the sort screen to take focus. */
async function begin(page: Page, name = "Start ranking") {
  await button(page, name).click();
  await expect(header(page)).toBeFocused();
}

async function backToSetup(page: Page) {
  await button(page, "← Back").click();
  await page.getByRole("button", { name: "Back to list", exact: true }).click();
  await expect(page.getByLabel("Edit item 1", { exact: true })).toBeVisible();
}

test("progress survives a reload and resumes at the same battle", async ({
  page,
}) => {
  await openSharedList(page);
  await begin(page);
  await page.keyboard.press("d");
  await page.keyboard.press("w");
  await expect(header(page)).toContainText("Battle #3");
  const battle = await header(page).textContent();

  await page.reload();
  await expect(page.getByText("In progress: Battle #3")).toBeVisible();
  await expect(button(page, "Start ranking")).toHaveCount(0);
  const resume = button(page, "Resume");
  await expect(resume).toHaveAccessibleDescription(/Battle #3 · \d+% sorted/);
  await resume.click();
  await expect(header(page)).toBeFocused();
  await expect(header(page)).toHaveText(battle!);

  // Undo reaches back past the reload.
  await page.keyboard.press("z");
  await expect(header(page)).toContainText("Battle #2");
  await page.keyboard.press("z");
  await expect(header(page)).toContainText("Battle #1");
});

test("Back says what happens to progress; Start over replaces it only once you choose", async ({
  page,
}) => {
  await openSharedList(page);
  await begin(page);
  await button(page, "← Back").click();
  await expect(page.getByRole("dialog")).toContainText(
    "You haven’t made any choices yet."
  );
  await page.getByRole("button", { name: "Keep ranking", exact: true }).click();
  // Focus is back on Back, which single keys leave alone.
  await header(page).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(header(page)).toContainText("Battle #2");
  await button(page, "← Back").click();
  await expect(page.getByRole("dialog")).toContainText(
    "Your progress is saved on this device."
  );
  await page.getByRole("button", { name: "Back to list", exact: true }).click();
  await expect(page.getByText("In progress: Battle #2")).toBeVisible();

  // Starting over and leaving without a choice keeps the old progress.
  await begin(page, "Start over");
  await expect(header(page)).toContainText("Battle #1");
  await backToSetup(page);
  await expect(page.getByText("In progress: Battle #2")).toBeVisible();

  // A new choice replaces it.
  await begin(page, "Start over");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(header(page)).toContainText("Battle #3");
  await backToSetup(page);
  await expect(page.getByText("In progress: Battle #3")).toBeVisible();
});

test("a finished ranking reopens to its results", async ({ page }) => {
  await openSharedList(page);
  await begin(page);
  for (const key of ["s", "w", "a"]) await page.keyboard.press(key);
  const cells = ["1", "Alpha", "1", "Beta", "2", "Gamma", "2", "Delta"];
  const table = page.getByRole("table", { name: "Ranking results" });
  await expect(table.getByRole("cell")).toHaveText(cells);

  await page.reload();
  await expect(page.getByText("You finished ranking this list.")).toBeVisible();
  await button(page, "View results").click();
  await expect(table.getByRole("cell")).toHaveText(cells);
  await expect(header(page)).toContainText("Ranking complete");

  // Undo from a resumed result returns to its last battle.
  await page.keyboard.press("z");
  await expect(table).toHaveCount(0);
  await expect(header(page)).toContainText("Alpha versus Gamma");
});

test("editing the list sets its progress aside", async ({ page }) => {
  await openSharedList(page);
  await begin(page);
  await page.keyboard.press("a");
  await backToSetup(page);
  await expect(button(page, "Resume")).toBeVisible();

  const first = page.getByLabel("Edit item 1", { exact: true });
  await first.fill("Alpha!");
  await expect(button(page, "Resume")).toHaveCount(0);
  await expect(button(page, "Start ranking")).toBeVisible();
  await expect(page.locator(".home-progress")).toHaveCount(0);

  // The same items in the same order find it again.
  await first.fill("Alpha");
  await expect(button(page, "Resume")).toBeVisible();
});

test("Back warns when the browser can't save", async ({ page }) => {
  await openSharedList(page);
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  await begin(page);
  await page.keyboard.press("a");
  await button(page, "← Back").click();
  await expect(page.getByRole("dialog")).toContainText(
    "This browser couldn’t save your progress"
  );
});

/** Downloads the Misorter JSON export from the open export dialog. */
async function downloadJson(page: Page) {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON" }).click();
  const path = await (await download).path();
  if (!path) throw new Error("Download missing");
  const text = await readFile(path, "utf8");
  await button(page, "Close").click();
  return text;
}

async function importText(page: Page, text: string) {
  await button(page, "Import list").click();
  await page.getByLabel("Paste list").fill(text);
}

const applyReplace = (page: Page) =>
  page.getByRole("button", { name: /^Import \d+ items$/ }).click();

test("an exported sort resumes on another device after import", async ({
  page,
  browser,
}) => {
  await openSharedList(page);
  await begin(page);
  // Nothing to save before the first choice.
  await button(page, "Export input list").click();
  await expect(page.getByRole("dialog")).toContainText(
    "Rankings are not included."
  );
  await button(page, "Close").click();
  // Focus is back on the export button, which single keys leave alone.
  await header(page).focus();
  await page.keyboard.press("d");
  await page.keyboard.press("w");
  await expect(header(page)).toContainText("Battle #3");
  const battle = await header(page).textContent();
  await button(page, "Export input list").click();
  await expect(page.getByRole("dialog")).toContainText(
    "Misorter JSON also saves your sort progress"
  );
  const file = await downloadJson(page);
  expect(JSON.parse(file)).toEqual({
    format: "misorter-list",
    version: 2,
    title: "Original",
    items: source.items,
    progress: { decisions: "rb" },
  });

  // A fresh browser has no saved progress until the file is imported.
  const other = await browser.newContext();
  const device = await other.newPage();
  await openSharedList(device);
  await expect(button(device, "Start ranking")).toBeVisible();
  await importText(device, file);
  await expect(device.getByRole("dialog")).toContainText(
    "Includes sort progress (Battle #3 · 50% sorted)."
  );
  await applyReplace(device);
  await expect(button(device, "Resume")).toHaveAccessibleDescription(
    "In progress: Battle #3 · 50% sorted."
  );
  await begin(device, "Resume");
  await expect(header(device)).toHaveText(battle!);
  // The decisions themselves came across: undo walks them back.
  await device.keyboard.press("z");
  await expect(header(device)).toContainText("Battle #2");
  await other.close();
});

const file = JSON.stringify({
  format: "misorter-list",
  version: 2,
  title: "Original",
  items: source.items,
  progress: { decisions: "rb" },
});

test("imported progress is dropped once the items change", async ({ page }) => {
  await openSharedList(page);
  await importText(page, file);
  await page.getByLabel(/^Item 1/).fill("Alpha!");
  await expect(page.getByRole("dialog")).toContainText(
    "Sort progress is kept only when replacing the list with its items unchanged."
  );
  await applyReplace(page);
  await expect(button(page, "Start ranking")).toBeVisible();

  // Appending changes the list too, even with the items untouched.
  await importText(page, file);
  await page.getByRole("radio", { name: "Add to list" }).click();
  await page.getByRole("button", { name: /^Add \d+ items$/ }).click();
  await expect(button(page, "Start ranking")).toBeVisible();
  // Nor was it saved for the file's own items, behind the appended list.
  await importText(page, file.replace(/,\s*"progress"[^}]*}/, ""));
  await applyReplace(page);
  await expect(button(page, "Start ranking")).toBeVisible();
  await expect(button(page, "Resume")).toHaveCount(0);
});

test("importing over this device's progress asks which to keep", async ({
  page,
}) => {
  await openSharedList(page);
  await begin(page);
  await page.keyboard.press("a");
  await backToSetup(page);
  await expect(page.getByText("In progress: Battle #2")).toBeVisible();

  await importText(page, file);
  const choice = page.getByLabel("Sort progress");
  await expect(choice).toHaveValue("file");
  await choice.selectOption({
    label: "Keep this device's (Battle #2 · 25% sorted)",
  });
  await applyReplace(page);
  await expect(page.getByText("In progress: Battle #2")).toBeVisible();

  await importText(page, file);
  await expect(choice).toHaveValue("file");
  await applyReplace(page);
  await expect(page.getByText("In progress: Battle #3")).toBeVisible();

  // Once they match there is nothing to choose.
  await importText(page, file);
  await expect(choice).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText(
    "Includes sort progress (Battle #3 · 50% sorted)."
  );
});

test("progress saved in the previous single-value format still resumes", async ({
  page,
}) => {
  const key = sortProgressKey(source.items.map(({ value }) => value));
  await page.addInitScript((key) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem(
      "misorter:sort-progress:v1",
      JSON.stringify({
        v: 1,
        entries: { [key]: { d: "rb", n: 3, p: 50, f: false, t: 1 } },
      })
    );
  }, key);
  await openSharedList(page);
  await expect(button(page, "Resume")).toHaveAccessibleDescription(
    "In progress: Battle #3 · 50% sorted."
  );
  expect(
    await page.evaluate(() => localStorage.getItem("misorter:sort-progress:v1"))
  ).toBeNull();
  await begin(page, "Resume");
  await expect(header(page)).toContainText("Battle #3");
  // The last choice is saved in the new format and survives a reload.
  await page.keyboard.press("w");
  await expect(header(page)).toContainText("Ranking complete");
  await page.reload();
  await expect(page.getByText("You finished ranking this list.")).toBeVisible();
});

test("two tabs sorting the same list ask before either overwrites the other", async ({
  page,
  context,
}) => {
  await openSharedList(page);
  const other = await context.newPage();
  await openSharedList(other);
  await begin(page);
  await begin(other);

  for (const key of ["d", "a", "a"]) await page.keyboard.press(key);
  await expect(header(page)).toContainText("Battle #4");
  const saved = () =>
    page.evaluate(
      (name) => JSON.parse(localStorage.getItem(name) ?? "null")?.d,
      `misorter:sort-progress:v2:${sortProgressKey(source.items.map(({ value }) => value))}`
    );
  expect(await saved()).toBe("rll");

  // The other tab hears about it and asks instead of saving over it.
  const prompt = other.getByRole("alertdialog");
  await other.keyboard.press("a");
  await expect(prompt).toContainText(
    /The other tab is at Battle #4 · \d+% sorted; this one is at Battle #2 /
  );
  expect(await saved()).toBe("rll");
  // Escape doesn't decide for them.
  await other.keyboard.press("Escape");
  await expect(
    prompt.getByRole("button", { name: "Keep this tab’s" })
  ).toBeVisible();
  await prompt.getByRole("button", { name: "Use the other tab’s" }).click();
  await expect(prompt).toHaveCount(0);
  await expect(header(other)).toContainText("Battle #4");
  await other.keyboard.press("z");
  await expect(header(other)).toContainText("Battle #3");
  expect(await saved()).toBe("rl");

  // The first tab now sees a different log than its own and asks too.
  const first = page.getByRole("alertdialog");
  await expect(first).toContainText("this one is at Battle #4");
  await first.getByRole("button", { name: "Keep this tab’s" }).click();
  await expect(first).toHaveCount(0);
  expect(await saved()).toBe("rll");
  await expect(header(page)).toContainText("Battle #4");
});

test("the list screen offers Resume as soon as another tab saves progress", async ({
  page,
  context,
}) => {
  await openSharedList(page);
  await expect(button(page, "Start ranking")).toBeVisible();
  const other = await context.newPage();
  await openSharedList(other);
  await begin(other);
  await other.keyboard.press("d");
  await expect(header(other)).toContainText("Battle #2");

  // No reload: the first tab hears the save and updates its prompt.
  await expect(button(page, "Resume")).toHaveAccessibleDescription(
    /In progress: Battle #2/
  );
  await expect(button(page, "Start ranking")).toHaveCount(0);
});
