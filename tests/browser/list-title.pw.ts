import { expect, test, type Page } from "@playwright/test";
import { mockTrpc } from "./mock-trpc";

const popular = [
  { label: "popular", title: "Popular", itemCount: 2, preview: ["One", "Two"] },
];

test.beforeEach(async ({ page }) => {
  await mockTrpc(page, {
    "listing.get": {
      label: "source",
      title: "Original",
      items: [{ value: "First" }, { value: "Second" }],
    },
  });
});

test("keyboard editing announces repairable errors and restores focus", async ({
  page,
}) => {
  await page.goto("/");
  const title = page.getByRole("button", { name: "Edit list title: misorter" });
  const pencil = page.getByRole("button", { name: "Edit title", exact: true });
  const input = page.getByRole("textbox", { name: "Edit list title" });

  await title.focus();
  await page.keyboard.press("Space");
  await expect(input).toBeFocused();
  expect(
    await input.evaluate((element: HTMLInputElement) => [
      element.selectionStart,
      element.selectionEnd,
    ])
  ).toEqual([0, "misorter".length]);
  await expect(input).toHaveAccessibleDescription(
    "Enter to save, Esc to cancel"
  );

  await input.fill(" ");
  await page.getByRole("button", { name: "Save title" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toHaveText("Enter a nonblank value.");
  await expect(input).toHaveAccessibleDescription(/Enter a nonblank value\./);

  await input.fill("My ranked list");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toBeVisible();
  await input.press("Enter");
  await expect(pencil).toBeFocused();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "My ranked list"
  );

  await page.keyboard.press("Enter");
  await input.fill("Unsaved change");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Save title" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(pencil).toBeFocused();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "My ranked list"
  );
});

test("double-click and the visible pencil both open the editor", async ({
  page,
}) => {
  await page.goto("/");
  const title = page.getByRole("button", { name: "Edit list title: misorter" });
  const input = page.getByRole("textbox", { name: "Edit list title" });
  await expect(title).toHaveAccessibleDescription(
    "Double-click or double-tap to edit"
  );
  await title.click();
  await expect(input).toHaveCount(0);
  await title.dblclick();
  await expect(input).toBeFocused();
  await page.getByRole("button", { name: "Cancel edit" }).click();
  await page.getByRole("button", { name: "Edit title", exact: true }).click();
  await expect(input).toBeFocused();
});

test("general tips appear automatically, remain readable and are dismissed once", async ({
  page,
}) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const title = page.getByRole("button", { name: "Edit list title: misorter" });
  const pencil = page.getByRole("button", { name: "Edit title", exact: true });
  const hint = page.getByRole("complementary", { name: "Quick tips" });
  await expect(pencil).toHaveCSS("opacity", "0");
  const titleBox = await title.boundingBox();
  const inputBox = await page
    .getByLabel("Add an item to the list")
    .boundingBox();

  // The general introduction appears without a hover and never moves focus.
  await page.clock.runFor(1000);
  await expect(hint).toBeVisible();
  expect(
    await page.evaluate(() => document.activeElement === document.body)
  ).toBe(true);
  await expect(
    hint.getByRole("button", { name: "Take a quick tour" })
  ).toBeVisible();
  await expect(pencil).toHaveCSS("opacity", "1");
  expect(await title.boundingBox()).toEqual(titleBox);
  expect(
    await page.getByLabel("Add an item to the list").boundingBox()
  ).toEqual(inputBox);

  // The tips sit below the editor's actions instead of over them.
  const hintBox = await hint.boundingBox();
  const startBox = await page
    .getByRole("button", { name: /^Start/ })
    .boundingBox();
  if (!hintBox || !startBox) throw new Error("Quick tips are not visible");
  expect(hintBox.y).toBeGreaterThanOrEqual(startBox.y + startBox.height);

  await page.mouse.move(0, 400);
  await page.clock.runFor(1000);
  await expect(hint).toBeVisible();
  await page.getByRole("button", { name: "Dismiss quick tips" }).click();
  await expect(hint).toHaveCount(0);
  await expect(page.getByLabel("Add an item to the list")).toBeFocused();
  await page.reload();
  await expect(pencil).toHaveCSS("opacity", "0");
  await title.hover();
  await page.clock.runFor(1000);
  await expect(pencil).toHaveCSS("opacity", "1");
  await expect(hint).toHaveCount(0);
  await page.mouse.move(0, 500);
  await page.clock.runFor(150);
  await expect(pencil).toHaveCSS("opacity", "1");
  await page.clock.runFor(150);
  await expect(pencil).toHaveCSS("opacity", "0");
});

test("keyboard focus reveals editing and Escape dismisses the one-time tip", async ({
  page,
}) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const title = page.getByRole("button", { name: "Edit list title: misorter" });
  const pencil = page.getByRole("button", { name: "Edit title", exact: true });
  const hint = page.getByRole("complementary", { name: "Quick tips" });
  await title.focus();
  await page.clock.runFor(1000);
  await expect(hint).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(pencil).toBeFocused();
  await expect(pencil).toHaveCSS("opacity", "1");
  // Moving through the editor's controls doesn't dismiss the tips after them.
  const close = page.getByRole("button", { name: "Dismiss quick tips" });
  for (let step = 0; step < 10; step++) {
    if (await close.evaluate((element) => element === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await expect(page.getByLabel("Add an item to the list")).toBeFocused();
  await expect(pencil).toHaveCSS("opacity", "0");
  await page.reload();
  await title.focus();
  await page.clock.runFor(1000);
  await expect(hint).toHaveCount(0);
});

test("Escape after clicking inside a hint moves focus to the add field", async ({
  page,
}) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.clock.runFor(1000);
  const hint = page.getByRole("complementary", { name: "Quick tips" });
  await hint.getByRole("heading", { name: "New to misorter?" }).click();
  await expect(hint).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await expect(page.getByLabel("Add an item to the list")).toBeFocused();
});

test("the discovery tip stays out of loaded lists and active drafts", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/?list=source");
  await page.getByRole("button", { name: "Edit list title: Original" }).hover();
  await page.clock.runFor(1000);
  await expect(
    page.getByRole("complementary", { name: "Quick tips" })
  ).toHaveCount(0);
  await page.goto("/");
  await page.getByLabel("Add an item to the list").fill("An item in progress");
  await page.getByRole("button", { name: "Edit list title: misorter" }).hover();
  await page.clock.runFor(1000);
  await expect(
    page.getByRole("complementary", { name: "Quick tips" })
  ).toHaveCount(0);
});

test("general tips and featured discovery get separate visits", async ({
  page,
}) => {
  await page.clock.install();
  await mockTrpc(page, ({ names, route }) => {
    if (!names.includes("listing.getFeatured")) return route.fallback();
    return { "listing.getFeatured": popular };
  });
  const loaded = page.waitForResponse((response) =>
    response.url().includes("listing.getFeatured")
  );
  await page.goto("/");
  await loaded;
  await page.clock.runFor(1000);
  const tips = page.getByRole("complementary", { name: "Quick tips" });
  const discovery = page.getByRole("complementary", {
    name: "Discover trending lists",
  });
  await expect(tips).toBeVisible();
  await expect(discovery).toHaveCount(0);
  await page.getByRole("button", { name: "Dismiss quick tips" }).click();
  await page.clock.runFor(2000);
  await expect(discovery).toHaveCount(0);
  const reloaded = page.waitForResponse((response) =>
    response.url().includes("listing.getFeatured")
  );
  await page.reload();
  await reloaded;
  await page.clock.runFor(1200);
  await expect(discovery).toBeVisible();
  await expect(tips).toHaveCount(0);
});

test("starting another action cancels the pending introduction", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.clock.runFor(1500);
  await expect(page.getByRole("dialog", { name: "Import list" })).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Quick tips" })
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.clock.runFor(1500);
  await expect(
    page.getByRole("complementary", { name: "Quick tips" })
  ).toHaveCount(0);
});

test("long title highlights stay clear of header controls", async ({
  page,
}) => {
  await mockTrpc(page, {
    "listing.get": {
      label: "long",
      title: "Favorites".repeat(20),
      items: [{ value: "First" }, { value: "Second" }],
    },
  });
  await page.goto("/?list=long");
  const title = page.getByRole("button", {
    name: /Edit list title: Favorites/,
  });
  for (const width of [1024, 601, 390]) {
    await page.setViewportSize({ width, height: 840 });
    await title.hover({ position: { x: 10, y: 10 } });
    await title.focus();
    const collisions = await page
      .locator(".home-titleContainer")
      .evaluate((region) => {
        const rect = region.getBoundingClientRect();
        // Include the focus outline and the larger tour spotlight.
        const clearance = 8;
        return [...document.querySelectorAll(".home-header button")]
          .filter((button) => !region.contains(button))
          .filter((button) => {
            const box = button.getBoundingClientRect();
            return (
              box.right > rect.left - clearance &&
              box.left < rect.right + clearance &&
              box.bottom > rect.top - clearance &&
              box.top < rect.bottom + clearance
            );
          })
          .map((button) => button.className);
      });
    expect(collisions, `at ${width}px`).toEqual([]);
  }
});

test.describe("touch editing", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 740 },
  });

  test("short titles stay on one line using the space beside the pencil", async ({
    page,
  }) => {
    await page.goto("/");
    const title = page.getByRole("heading", { level: 1 });
    const pencil = page.getByRole("button", {
      name: "Edit title",
      exact: true,
    });
    await expect(title).toHaveText("misorter");
    await page.evaluate(() => document.fonts.ready);
    const rowHeight = (await pencil.boundingBox())!.height;
    expect((await title.boundingBox())!.height).toBeLessThanOrEqual(rowHeight);

    // Fits at 320px only if the spacer opposite the pencil can shrink.
    await pencil.tap();
    await page.getByLabel("Edit list title").fill("Favorite songs");
    await page.getByRole("button", { name: "Save title" }).tap();
    await expect(title).toHaveText("Favorite songs");
    expect((await title.boundingBox())!.height).toBeLessThanOrEqual(rowHeight);
  });

  test("double-tap and pencil work in both themes with long titles", async ({
    page,
  }) => {
    await page.goto("/");
    for (const theme of ["light", "dark"]) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute("data-theme", value),
        theme
      );
      const title = page.getByRole("heading", { level: 1 }).getByRole("button");
      const input = page.getByRole("textbox", { name: "Edit list title" });
      await expect(
        page.getByRole("button", { name: "Edit title", exact: true })
      ).toHaveCSS("opacity", "1");
      const box = await title.boundingBox();
      if (!box) throw new Error("Title is not visible");
      await page.touchscreen.tap(box.x + box.width / 2, box.y + 15);
      await expect(input).toHaveCount(0);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + 15);
      await expect(input).toBeFocused();
      await page.getByRole("button", { name: "Cancel edit" }).tap();
      const pencil = page.getByRole("button", {
        name: "Edit title",
        exact: true,
      });
      await pencil.tap();
      await expect(input).toBeFocused();
      await input.fill("Long".repeat(60));
      await page.getByRole("button", { name: "Save title" }).tap();
      await expect(title).toHaveText("Long".repeat(60));
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true);
      const pencilBox = await pencil.boundingBox();
      expect(pencilBox?.height).toBeGreaterThanOrEqual(44);
      expect(pencilBox?.width).toBeGreaterThanOrEqual(44);
    }
  });
});

test("Enter that confirms an IME candidate does not add the item", async ({
  page,
}) => {
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "Add an item to the list" });
  await input.fill("寿司");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toHaveValue("寿司");
  await input.press("Enter");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "寿司"
  );
});

test("Twitch sign-in warns before leaving an active ranking", async ({
  page,
}) => {
  await page.goto("/?list=source");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page
    .getByRole("button", { name: "Sign in through twitch to create polls" })
    .click();
  await expect(page.getByText(/ranking progress will be lost/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL(/list=source/);
  await expect(page.locator(".sort-gridHeader")).toContainText("Battle #1");
});

/** Every visible control on the page that `region` overlaps. */
const coveredControls = (page: Page, region: string) =>
  page.evaluate((selector) => {
    const tip = document.querySelector(selector)?.getBoundingClientRect();
    if (!tip) return ["(no tip)"];
    return [...document.querySelectorAll("button, input, textarea, a")]
      .filter((control) => !control.closest(selector))
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.left < tip.right &&
          box.right > tip.left &&
          box.top < tip.bottom &&
          box.bottom > tip.top
        );
      })
      .map(
        (control) => control.getAttribute("aria-label") ?? control.textContent
      );
  }, region);

for (const viewport of [
  { width: 390, height: 844 },
  // 200% zoom of a 1280×800 window.
  { width: 640, height: 400 },
]) {
  test(`tips never cover a control at ${viewport.width}×${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.clock.install();
    await mockTrpc(page, { "listing.getFeatured": popular });
    await page.goto("/");
    await page.clock.runFor(1000);
    const tips = page.getByRole("complementary", { name: "Quick tips" });
    await expect(tips).toBeVisible();
    expect(await coveredControls(page, ".usageTips-region")).toEqual([]);
    await page
      .getByRole("button", { name: "Import list", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Import list" })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // The next visit introduces trending lists the same way.
    await page.reload();
    await page.clock.runFor(1200);
    const discovery = page.getByRole("complementary", {
      name: "Discover trending lists",
    });
    await expect(discovery).toBeVisible();
    expect(await coveredControls(page, ".usageTips-region")).toEqual([]);
    await discovery.getByRole("button", { name: "Explore lists" }).click();
    await expect(page.getByRole("radio", { name: /Popular/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Trending lists", exact: true })
    ).toBeFocused();
    await expect(discovery).toHaveCount(0);
  });
}
