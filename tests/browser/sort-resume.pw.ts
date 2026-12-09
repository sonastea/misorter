import { expect, test, type Page } from "@playwright/test";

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
            name === "listing.get"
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
async function begin(page: Page, name = "Start") {
  await button(page, name).click();
  await expect(header(page)).toBeFocused();
}

async function backToSetup(page: Page) {
  await button(page, "← Back").click();
  await page.getByRole("button", { name: "Confirm Button" }).click();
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
  await expect(button(page, "Start")).toHaveCount(0);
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

test("Back says progress is kept; Start over replaces it only once you choose", async ({
  page,
}) => {
  await openSharedList(page);
  await begin(page);
  await page.keyboard.press("ArrowLeft");
  await expect(header(page)).toContainText("Battle #2");
  await button(page, "← Back").click();
  await expect(page.getByRole("dialog")).toContainText(
    "Your progress is saved on this device."
  );
  await page.getByRole("button", { name: "Confirm Button" }).click();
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
  await expect(header(page)).toContainText("100% sorted.");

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
  await expect(button(page, "Start")).toBeVisible();
  await expect(page.locator(".home-progress")).toHaveCount(0);

  // The same items in the same order find it again.
  await first.fill("Alpha");
  await expect(button(page, "Resume")).toBeVisible();
});

test("undoing every choice clears the save", async ({ page }) => {
  await openSharedList(page);
  await begin(page);
  await page.keyboard.press("a");
  await expect(header(page)).toContainText("Battle #2");
  const saved = () =>
    page.evaluate(() => localStorage.getItem("misorter:sort-progress:v1"));
  expect(await saved()).not.toBeNull();
  await page.keyboard.press("z");
  await expect(header(page)).toContainText("Battle #1");
  await button(page, "← Back").click();
  await expect(page.getByRole("dialog")).toContainText(
    "You haven’t made any choices yet."
  );
  await page.getByRole("button", { name: "Confirm Button" }).click();
  await expect(button(page, "Start")).toBeVisible();
  expect(await saved()).toBeNull();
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
