import { expect, test, type Page } from "@playwright/test";

const items = ["Alpha", "Beta", "Gamma", "Delta"];

async function startSorting(page: Page, values = items, share = false) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    // Leave link creation pending unless asked; sorting must not depend on it.
    if (names.includes("listing.create") && !share) return;
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.getFeatured"
              ? []
              : name === "listing.create"
                ? {
                    ...(
                      route.request().postDataJSON() as Record<
                        string,
                        { json: object }
                      >
                    )["0"].json,
                    label: "keys",
                  }
                : null,
        },
      },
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
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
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

  // The finished ranking leads, announced from the header.
  await expect(header).toBeFocused();
  await expect(header).toContainText("Ranking complete");
  await expect(
    page.getByRole("table", { name: "Ranking results" }).getByRole("cell")
  ).toHaveText(cells);

  // Choices are finished; choice keys no longer do anything.
  await page.keyboard.press("ArrowRight");
  await expect(header).toBeFocused();
  await expect(header).toContainText("Ranking complete");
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
  const table = page.getByRole("table", { name: "Ranking results" });
  await expect(header).toBeFocused();
  await expect(table).toBeVisible();
  await page.keyboard.press("z");
  await expect(table).toHaveCount(0);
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
  const cancel = page.getByRole("button", {
    name: "Keep ranking",
    exact: true,
  });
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

const hint = (page: Page) =>
  page.getByRole("complementary", { name: "Keyboard tip" });

test("the first sort shows a keyboard hint; the full legend opens on demand", async ({
  page,
}) => {
  const header = await startSorting(page);
  const toggle = page.getByRole("button", { name: "Keyboard shortcuts" });
  await expect(hint(page)).toContainText("Press ? for every key.");
  await expect(tips(page)).toHaveCount(0);
  // The hint doesn't take focus from the battle.
  await expect(header).toBeFocused();

  await hint(page).getByRole("button", { name: "Got it" }).click();
  await expect(hint(page)).toHaveCount(0);

  await toggle.click();
  await expect(tips(page)).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(tips(page)).toContainText("Up arrow or W");
  // Dismissal returns focus to the button that owns the callout.
  await tips(page).getByRole("button", { name: "Got it" }).click();
  await expect(tips(page)).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await toggle.click();
  await expect(tips(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tips(page)).toHaveCount(0);
  await header.focus();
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
  await page.getByRole("button", { name: "Back to list", exact: true }).click();
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  await expect(header).toBeFocused();
  await expect(hint(page)).toHaveCount(0);
});

test("a choice dismisses the keyboard hint for good", async ({ page }) => {
  const header = await startSorting(page);
  await expect(hint(page)).toBeVisible();
  await page.getByRole("button", { name: "Both", exact: true }).click();
  await expect(header).toContainText("Battle #2");
  await expect(hint(page)).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      localStorage.getItem("misorter:sort-shortcut-tips-dismissed:v1")
    )
  ).toBe("true");
});

test("sorting by keyboard dismisses the hint", async ({ page }) => {
  const header = await startSorting(page);
  await page.keyboard.press("s");
  await expect(header).toContainText("Battle #2");
  await expect(hint(page)).toHaveCount(0);
});

/** Whether `a` and `b` overlap on screen. */
async function overlaps(
  a: ReturnType<Page["locator"]>,
  b: ReturnType<Page["locator"]>
) {
  const [x, y] = [await a.boundingBox(), await b.boundingBox()];
  if (!x || !y) return false;
  return (
    x.x < y.x + y.width &&
    y.x < x.x + x.width &&
    x.y < y.y + y.height &&
    y.y < x.y + x.height
  );
}

for (const width of [320, 1280]) {
  test(`the keyboard hint covers no control at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await startSorting(page);
    await expect(hint(page)).toBeVisible();
    const controls = page.locator(
      ".sort-container button:not(.sort-tipsHintDismiss)"
    );
    for (const control of await controls.all()) {
      if (!(await control.isVisible())) continue;
      expect(await overlaps(hint(page), control)).toBe(false);
    }
  });
}

test("the keys legend closes once focus moves past it", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const header = await startSorting(page);
  await page.keyboard.press("?");
  await expect(tips(page)).toBeVisible();
  // Focus heads for controls the callout lies over.
  await page.keyboard.press("Tab");
  await expect(tips(page)).toHaveCount(0);

  await header.focus();
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  await expect(tips(page)).toBeVisible();
  await page.getByRole("button", { name: "Undo last choice" }).focus();
  await expect(tips(page)).toHaveCount(0);
});

test("single keys never act from an unrelated control", async ({ page }) => {
  const header = await startSorting(page, items, true);
  await expect(
    page.getByRole("button", { name: "Share a direct link to this list" })
  ).toBeEnabled();
  for (const name of [
    "Share a direct link to this list",
    "Export input list",
    "Keyboard shortcuts",
    "← Back",
  ]) {
    await page.getByRole("button", { name, exact: true }).focus();
    for (const key of ["d", "ArrowLeft", "h"]) await page.keyboard.press(key);
  }
  await expect(header).toContainText("Battle #1");
  await expect(page.getByRole("region", { name: "Sort history" })).toHaveCount(
    0
  );
  // The sort's own controls keep them.
  await page.getByRole("button", { name: "Undo last choice" }).focus();
  await page.keyboard.press("d");
  await expect(header).toContainText("Battle #2");
  await page.locator(".sort-leftField").focus();
  await page.keyboard.press("a");
  await expect(header).toContainText("Battle #3");
});

test("single-key shortcuts can be turned off, and stay off", async ({
  page,
}) => {
  const header = await startSorting(page);
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  const toggle = tips(page).getByRole("switch", {
    name: "Single-key shortcuts",
  });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(tips(page)).toContainText("Keys do nothing while off");
  await page.keyboard.press("Escape");
  await expect(tips(page)).toHaveCount(0);

  await header.focus();
  for (const key of ["a", "ArrowRight", "?", "h"])
    await page.keyboard.press(key);
  await expect(header).toContainText("Battle #1");
  await expect(tips(page)).toHaveCount(0);
  await expect(page.locator(".sort-leftField")).not.toHaveAttribute(
    "aria-keyshortcuts"
  );
  await expect(page.locator(".sort-keys").first()).toBeHidden();

  expect(
    await page.evaluate(() =>
      localStorage.getItem("misorter:sort-shortcuts:v1")
    )
  ).toBe("off");
  await page.getByRole("button", { name: "← Back", exact: true }).click();
  await page.getByRole("button", { name: "Back to list", exact: true }).click();
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  await expect(header).toBeFocused();
  await page.keyboard.press("a");
  await expect(header).toContainText("Battle #1");

  // And back on.
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  await tips(page).getByRole("switch").click();
  await header.focus();
  await page.keyboard.press("a");
  await expect(header).toContainText("Battle #2");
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
  await startSorting(page);
  await expect(page.locator(".sort-keys").first()).toBeHidden();
  for (const hint of await page.locator(".sort-step .sort-key").all()) {
    await expect(hint).toBeHidden();
  }
  await expect(
    page.getByRole("button", { name: "Keyboard shortcuts" })
  ).toBeHidden();
  await expect(hint(page)).toBeHidden();
  await expect(tips(page)).toHaveCount(0);
  await context.close();
});

test("long items keep the cards short, and their full text is a button away", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Two valid 2,000-character items of 1,000 lines each.
  const tall = "x\n".repeat(999);
  const [left, right] = [`${tall}1`, `${tall}2`];
  await startSorting(page, ["placeholder", "items"]);
  // Newlines need an import; the add box keeps one line.
  await page.getByRole("button", { name: "← Back", exact: true }).click();
  await page.getByRole("button", { name: "Back to list", exact: true }).click();
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("Paste list").fill(
    JSON.stringify({
      format: "misorter-list",
      version: 1,
      title: "Tall",
      items: [{ value: left }, { value: right }],
    })
  );
  await page.getByRole("button", { name: "Import 2 items" }).click();
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  await expect(page.locator(".sort-gridHeader")).toBeFocused();
  for (const selector of [".sort-leftField", ".sort-rightField"]) {
    const card = await page.locator(selector).boundingBox();
    expect(card!.height).toBeLessThan(250);
  }
  // Every choice stays on the first screen.
  for (const name of ["Both", "No opinion"]) {
    const box = await page
      .getByRole("button", { name, exact: true })
      .boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  }
  // The cards still carry their whole item as their name.
  await expect(page.locator(".sort-leftField")).toHaveAccessibleName(/^x x x/);

  const more = page.getByRole("button", { name: "Show full items" });
  await more.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "This battle" });
  await expect(
    dialog.getByRole("region", { name: "Left item" }).locator("p")
  ).toHaveJSProperty("textContent", left);
  await expect(
    dialog.getByRole("region", { name: "Right item" }).locator("p")
  ).toHaveJSProperty("textContent", right);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(more).toBeFocused();

  await page.locator(".sort-gridHeader").focus();
  await page.keyboard.press("a");
  await expect(page.locator(".sort-gridHeader")).toContainText(
    "Ranking complete"
  );
});

test("short items show no full-text button", async ({ page }) => {
  await startSorting(page);
  await expect(
    page.getByRole("button", { name: "Show full items" })
  ).toHaveCount(0);
});

test("each battle asks its question and says what the tie buttons do", async ({
  page,
}) => {
  await startSorting(page);
  await expect(page.getByText("Which do you prefer?")).toBeVisible();
  for (const name of ["Both", "No opinion"]) {
    await expect(
      page.getByRole("button", { name, exact: true })
    ).toHaveAccessibleDescription("Both and No opinion each count as a tie.");
  }
});
