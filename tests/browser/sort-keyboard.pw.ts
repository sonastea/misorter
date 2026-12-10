import { expect, test, type Page } from "@playwright/test";

const items = ["Alpha", "Beta", "Gamma", "Delta"];

async function startSorting(page: Page, values = items) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    // Leave link creation pending; sorting must not depend on it.
    if (names.includes("listing.create")) return;
    const results = names.map((name) => ({
      result: { data: { json: name === "listing.getFeatured" ? [] : null } },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
  await page.goto("/");
  // New items are added to the top of the list.
  for (const value of [...values].reverse()) {
    await page
      .getByLabel("Add an item to the list", { exact: true })
      .fill(value);
    await page.getByRole("button", { name: "Add item to the list" }).click();
  }
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const header = page.locator(".sort-gridHeader");
  await expect(header).toBeFocused();
  return header;
}

const tips = (page: Page) =>
  page.getByRole("complementary", { name: "Sort with your keyboard" });

const cells = ["1", "Alpha", "1", "Beta", "2", "Gamma", "2", "Delta"];

test("arrow keys and WASD rank the list without a pointer", async ({
  page,
}) => {
  const header = await startSorting(page);
  await expect(header).toContainText("Gamma versus Delta");

  await page.keyboard.press("s");
  await expect(header).toContainText("Battle #2");
  await expect(header).toContainText("Alpha versus Beta");
  await page.keyboard.press("ArrowUp");
  await expect(header).toContainText("Alpha versus Gamma");
  await page.keyboard.press("a");

  const toggle = page.getByRole("button", { name: "Collapse results" });
  await expect(toggle).toBeFocused();
  await expect(
    page.getByRole("table", { name: "Ranking results" }).getByRole("cell")
  ).toHaveText(cells);

  // Choices are finished; choice keys no longer do anything.
  await page.keyboard.press("ArrowRight");
  await expect(toggle).toBeFocused();
  await expect(header).toContainText("100% sorted.");
});

test("right-side keys pick the right item", async ({ page }) => {
  const header = await startSorting(page);
  await page.keyboard.press("ArrowRight");
  await expect(header).toContainText("Alpha versus Beta");
  await page.keyboard.press("d");
  await expect(header).toContainText("Battle #3");
  await expect(header).toContainText("Beta versus Delta");
});

test("undo steps back through choices, including from the results", async ({
  page,
}) => {
  const header = await startSorting(page);
  const undo = page.getByRole("button", { name: "Undo last choice" });
  await expect(undo).toHaveAttribute("aria-disabled", "true");

  // Nothing to undo yet.
  await page.keyboard.press("z");
  await expect(header).toContainText("Battle #1");

  await page.keyboard.press("ArrowRight");
  await expect(header).toContainText("Battle #2");
  await expect(undo).toHaveAttribute("aria-disabled", "false");
  await page.keyboard.press("z");
  await expect(header).toContainText("Battle #1");
  await expect(header).toContainText("Gamma versus Delta");
  await expect(undo).toHaveAttribute("aria-disabled", "true");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowLeft");
  await expect(header).toContainText("Battle #3");
  await page.keyboard.press("Backspace");
  await expect(header).toContainText("Battle #2");
  await expect(header).toContainText("Alpha versus Beta");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(header).toContainText("Battle #1");

  // Finish, then take back the final choice.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowRight");
  const toggle = page.getByRole("button", { name: "Collapse results" });
  await expect(toggle).toBeFocused();
  await page.keyboard.press("z");
  await expect(toggle).toHaveCount(0);
  await expect(header).toBeFocused();
  await expect(header).toContainText("Battle #3");
  await expect(header).toContainText("Alpha versus Gamma");
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("table", { name: "Ranking results" }).getByRole("cell")
  ).toHaveText(cells);

  // The button undoes too, and keeps focus while doing so.
  await undo.click();
  await expect(undo).toBeFocused();
  await expect(header).toContainText("Alpha versus Gamma");
  await expect(page.getByRole("table")).toHaveCount(0);
});

test("a held key counts once", async ({ page }) => {
  const header = await startSorting(page);
  const press = (repeat: boolean) =>
    page.evaluate(
      (repeat) =>
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowLeft",
            repeat,
            bubbles: true,
          })
        ),
      repeat
    );
  // The first press of a held key chooses (and proves events get through)...
  await press(false);
  await expect(header).toContainText("Battle #2");
  // ...the auto-repeats that follow do not.
  await press(true);
  await press(true);
  await expect(header).toContainText("Battle #2");
});

test("shortcuts only act on plain keys while focus is in the sort", async ({
  page,
}) => {
  const header = await startSorting(page);
  // Browser and OS combos, and unbound keys, are left alone.
  for (const key of [
    "Alt+ArrowLeft",
    "Shift+ArrowRight",
    "Shift+A",
    "ControlOrMeta+ArrowLeft",
    "ControlOrMeta+a",
    "x",
  ]) {
    await page.keyboard.press(key);
  }
  // A control outside the sort (here the theme toggle) keeps its keys.
  await page
    .getByRole("button", { name: /^Switch to (light|dark) mode$/ })
    .focus();
  for (const key of ["a", "ArrowRight", "z", "h"]) {
    await page.keyboard.press(key);
  }
  // So does a dialog, which renders outside the sort.
  await page.getByRole("button", { name: "← Back", exact: true }).click();
  const cancel = page.getByRole("button", { name: "Cancel Button" });
  await expect(cancel).toBeAttached();
  for (const key of ["ArrowLeft", "d", "Backspace", "Escape"]) {
    await page.keyboard.press(key);
  }
  await expect(cancel).toHaveCount(0);
  await expect(header).toContainText("Battle #1");
  await expect(page.getByRole("region", { name: "Sort history" })).toHaveCount(
    0
  );
  // Back inside the sort, the same key chooses.
  await header.focus();
  await page.keyboard.press("a");
  await expect(header).toContainText("Battle #2");
});

test("choice buttons advertise their shortcuts", async ({ page }) => {
  await startSorting(page);
  const expected = [
    [page.locator(".sort-leftField"), "ArrowLeft A", "←A"],
    [page.getByRole("button", { name: "Both" }), "ArrowUp W", "↑W"],
    [page.getByRole("button", { name: "No opinion" }), "ArrowDown S", "↓S"],
    [page.locator(".sort-rightField"), "ArrowRight D", "→D"],
  ] as const;
  for (const [button, shortcuts, hint] of expected) {
    await expect(button).toHaveAttribute("aria-keyshortcuts", shortcuts);
    await expect(button.locator(".sort-keys")).toBeVisible();
    await expect(button.locator(".sort-keys")).toHaveText(hint);
  }
  // Hints are decorative; names stay the item text.
  await expect(page.locator(".sort-leftField")).toHaveAccessibleName("Gamma");
});

test("long items never run into the key hints", async ({ page }) => {
  const long = "A very long item name that wraps onto several lines ".repeat(4);
  await startSorting(page, [long, `${long}!`]);
  for (const selector of [".sort-leftField", ".sort-rightField"]) {
    const label = await page
      .locator(`${selector} .sort-choiceLabel`)
      .boundingBox();
    const keys = await page.locator(`${selector} .sort-keys`).boundingBox();
    const card = await page.locator(selector).boundingBox();
    expect(label!.y + label!.height).toBeLessThanOrEqual(keys!.y);
    expect(keys!.y + keys!.height).toBeLessThanOrEqual(card!.y + card!.height);
  }
});

test("keyboard tips pop up on the first sort and can be brought back", async ({
  page,
}) => {
  await page.clock.install();
  const header = await startSorting(page);
  await page.clock.runFor(1000);
  const toggle = page.getByRole("button", { name: "Keyboard shortcuts" });
  await expect(tips(page)).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(tips(page)).toContainText("Up arrow or W");
  // The callout doesn't take focus from the battle.
  await expect(header).toBeFocused();

  // Dismissal returns focus to the button that owns the callout.
  await page.getByRole("button", { name: "Got it" }).click();
  await expect(tips(page)).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await toggle.click();
  await expect(tips(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tips(page)).toHaveCount(0);
  await page.keyboard.press("?");
  await expect(tips(page)).toBeVisible();
  await page.keyboard.press("?");
  await expect(tips(page)).toHaveCount(0);

  // Dismissal is remembered for later sorts and visits.
  expect(
    await page.evaluate(() =>
      localStorage.getItem("misorter:sort-shortcut-tips-dismissed:v1")
    )
  ).toBe("true");
  await page.getByRole("button", { name: "← Back", exact: true }).click();
  await page.getByRole("button", { name: "Confirm Button" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(header).toBeFocused();
  await page.clock.runFor(2000);
  await expect(tips(page)).toHaveCount(0);
});

test("a choice closes the keyboard tips for good", async ({ page }) => {
  const header = await startSorting(page);
  await expect(tips(page)).toBeVisible();
  await page.getByRole("button", { name: "Both", exact: true }).click();
  await expect(header).toContainText("Battle #2");
  await expect(tips(page)).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      localStorage.getItem("misorter:sort-shortcut-tips-dismissed:v1")
    )
  ).toBe("true");
});

test("sorting by keyboard before the tips appear skips them", async ({
  page,
}) => {
  await page.clock.install();
  const header = await startSorting(page);
  await page.keyboard.press("s");
  await expect(header).toContainText("Battle #2");
  await page.clock.runFor(2000);
  await expect(tips(page)).toHaveCount(0);
});

test("keyboard choices flash their button and remember the tips once", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const writes: string[] = [];
    (window as unknown as { writes: string[] }).writes = writes;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      writes.push(key);
      return setItem.call(this, key, value);
    };
  });
  const header = await startSorting(page, [
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
  ]);
  const left = page.locator(".sort-leftField");
  await page.keyboard.press("a");
  await expect(left).toHaveAttribute("data-pressed", "");
  // A quick second press restarts the running press animation.
  await page.keyboard.press("a");
  await expect(header).toContainText("Battle #3");
  expect(
    await left.evaluate((button) =>
      button
        .getAnimations({ subtree: true })
        .every((animation) => (animation.currentTime as number) < 180)
    )
  ).toBe(true);
  await expect(left).not.toHaveAttribute("data-pressed");
  await page.keyboard.press("d");
  await expect(header).toContainText("Battle #4");
  const writes = await page.evaluate(
    () => (window as unknown as { writes: string[] }).writes
  );
  expect(
    writes.filter((key) => key === "misorter:sort-shortcut-tips-dismissed:v1")
  ).toHaveLength(1);
});

test("touch screens get no key hints or keyboard tips", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.clock.install();
  await startSorting(page);
  await expect(page.locator(".sort-keys").first()).toBeHidden();
  for (const hint of await page.locator(".sort-step .sort-key").all()) {
    await expect(hint).toBeHidden();
  }
  await expect(
    page.getByRole("button", { name: "Keyboard shortcuts" })
  ).toBeHidden();
  await page.clock.runFor(2000);
  await expect(tips(page)).toHaveCount(0);
  await context.close();
});
