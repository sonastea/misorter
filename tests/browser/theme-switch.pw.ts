import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockTrpc } from "./mock-trpc";

test.beforeEach(async ({ page }) => {
  await mockTrpc(page);
});

const themeSwitch = (page: Page) =>
  page.getByRole("switch", { name: "Dark mode", exact: true });

/** Running motion in the switch (the global reduced-motion rule leaves
    0.01ms transitions, which don't move anything). */
const thumbAnimations = (page: Page) =>
  page.evaluate(
    () =>
      document
        .querySelector(".themeSwitch")!
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            animation instanceof CSSTransition &&
            ["transform", "opacity"].includes(animation.transitionProperty) &&
            Number(animation.effect?.getTiming().duration) > 1
        ).length
  );

async function apart(a: Locator, b: Locator) {
  const one = (await a.boundingBox())!;
  const two = (await b.boundingBox())!;
  return (
    one.x + one.width <= two.x ||
    two.x + two.width <= one.x ||
    one.y + one.height <= two.y ||
    two.y + two.height <= one.y
  );
}

test("the theme switch is a named switch that Space, Enter and clicks flip", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const control = themeSwitch(page);
  const html = page.locator("html");
  await expect(control).toHaveAttribute("aria-checked", "false");
  await expect(html).toHaveAttribute("data-theme", "light");
  // The icons are decoration; the state is aria-checked.
  for (const svg of await control.locator("svg").all())
    await expect(svg).toHaveAttribute("aria-hidden", "true");

  await control.click();
  await expect(control).toHaveAttribute("aria-checked", "true");
  await expect(html).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("dark");

  await control.focus();
  await page.keyboard.press("Space");
  await expect(control).toHaveAttribute("aria-checked", "false");
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("Enter");
  await expect(control).toHaveAttribute("aria-checked", "true");
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(control).toBeFocused();

  // The choice is kept across visits.
  await page.reload();
  await expect(themeSwitch(page)).toHaveAttribute("aria-checked", "true");
});

test("the thumb slides only when switched, never on first paint", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(themeSwitch(page)).toHaveAttribute("aria-checked", "true");
  expect(await thumbAnimations(page)).toBe(0);
  await themeSwitch(page).click();
  expect(await thumbAnimations(page)).toBeGreaterThan(0);
  // Settled at the sun end.
  await expect.poll(() => thumbAnimations(page)).toBe(0);
  const thumb = page.locator(".themeSwitch-thumb");
  await expect(thumb).toHaveCSS("transform", "none");
});

test("nothing moves with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto("/");
  await themeSwitch(page).click();
  await expect(themeSwitch(page)).toHaveAttribute("aria-checked", "true");
  expect(await thumbAnimations(page)).toBe(0);
});

for (const [width, height] of [
  [320, 640],
  [390, 844],
  [600, 800],
  [844, 390],
  [1200, 500],
]) {
  test(`compact header shares the title row at ${width}×${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const more = page.getByRole("button", { name: "More options" });
    const trending = page.getByRole("button", { name: "Trending lists" });
    const title = page.getByRole("heading", { level: 1 });
    const center = (await title.boundingBox())!;
    expect(center.x + center.width / 2).toBeCloseTo(width / 2, 0);
    for (const button of [more, trending]) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.y).toBeCloseTo(center.y, 0);
      expect(await apart(button, title)).toBe(true);
    }
    await page.getByRole("button", { name: "Edit title", exact: true }).click();
    await expect(more).toBeHidden();
    await expect(trending).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(more).toBeVisible();
    await expect(trending).toBeVisible();
  });
}

test("compact options supports keyboard theme changes across a resize", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const more = page.getByRole("button", { name: "More options" });
  await more.press("Enter");
  await page.keyboard.press("Tab");
  await expect(themeSwitch(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(themeSwitch(page)).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(themeSwitch(page)).toBeHidden();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(themeSwitch(page)).toBeChecked();
});

test("compact options dismisses on outside clicks and tabbing away", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const more = page.getByRole("button", { name: "More options" });
  await more.click();
  await expect(themeSwitch(page)).toBeVisible();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(more).toHaveAttribute("aria-expanded", "false");

  await more.press("Enter");
  await page.keyboard.press("Tab");
  await expect(themeSwitch(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Quick tour" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Help & Feedback" })
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(more).not.toBeFocused();
});

for (const width of [601, 1024, 1440]) {
  test(`the header pills clear each other at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/");
    const trending = page.getByRole("button", {
      name: "Trending lists",
      exact: true,
    });
    const help = page.getByRole("button", {
      name: "Help & Feedback",
      exact: true,
    });
    const control = themeSwitch(page);
    const box = (await control.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    // Same height and row as the other pills.
    const trendingBox = (await trending.boundingBox())!;
    expect(box.y).toBeCloseTo(trendingBox.y, 0);
    expect(box.height).toBeCloseTo(trendingBox.height, 0);
    expect(await apart(control, trending)).toBe(true);
    expect(await apart(control, help)).toBe(true);
    expect(await apart(trending, help)).toBe(true);
    if (width < 1120) {
      expect((await help.boundingBox())!.y).toBeCloseTo(box.y, 0);
    }
    await expect(help).toHaveAccessibleName("Help & Feedback");
  });
}
