import { expect, test, type Page } from "@playwright/test";

type List = { label: string; title: string; items: { value: string }[] };
// What `listing.get` does for a label: answer, answer null (deleted), fail
// at the network, or wait for the test to release it.
type GetBehavior = List | null | "fail" | Promise<List>;

const chosen: List = {
  label: "chosen",
  title: "Chosen",
  items: ["Alpha", "Beta", "Gamma"].map((value) => ({ value })),
};
const previews = [
  {
    label: "chosen",
    title: "Chosen",
    itemCount: 3,
    preview: ["Alpha", "Beta"],
  },
  { label: "other", title: "Other", itemCount: 1, preview: ["Solo"] },
];

async function featuredApi(page: Page, gets: Record<string, GetBehavior>) {
  const reads: string[] = [];
  const visits: { label: string; source: string }[] = [];
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    if (names.includes("listing.createVisit")) {
      const input = route.request().postDataJSON() as Record<
        string,
        { json: { label: string; source: string } }
      >;
      visits.push(input["0"].json);
    }
    let list: List | null = null;
    if (names.includes("listing.get")) {
      const { json } = JSON.parse(url.searchParams.get("input") ?? "{}") as {
        json: { label: string };
      };
      reads.push(json.label);
      const behavior = gets[json.label];
      if (behavior === "fail") return route.abort();
      list = behavior instanceof Promise ? await behavior : (behavior ?? null);
    }
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.getFeatured"
              ? previews
              : name === "listing.get"
                ? list
                : null,
        },
      },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
  return { reads, visits };
}

const openDialog = async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: /trending lists/i }).click();
  await expect(page.getByRole("radio", { name: /Chosen/ })).toBeVisible();
};
const tryIt = (page: Page) =>
  page.getByRole("button", {
    name: /Open selected list|Try again|Loading list/,
  });

test("previews show the item count and first items; trying one loads it whole", async ({
  page,
}) => {
  const api = await featuredApi(page, { chosen });
  await openDialog(page);
  const option = page.getByRole("radio", { name: /Chosen/ });
  await expect(option).toContainText("3 items · Alpha · Beta");
  await option.click();
  await tryIt(page).click();

  // The whole list, including items the preview left out.
  for (const [index, value] of ["Alpha", "Beta", "Gamma"].entries())
    await expect(
      page.getByLabel(`Edit item ${index + 1}`, { exact: true })
    ).toHaveValue(value);
  await expect(page).toHaveURL(/list=chosen/);
  await expect
    .poll(() => api.visits)
    .toEqual([{ label: "chosen", source: "FEATURED" }]);
  // The new URL reused the load (it seeded the page's list query).
  expect(api.reads).toEqual(["chosen"]);
});

test("hovering a preview loads the full list, which Open selected list reuses", async ({
  page,
}) => {
  const api = await featuredApi(page, { chosen });
  await openDialog(page);
  const option = page.getByRole("radio", { name: /Chosen/ });
  expect(api.reads).toEqual([]);

  await option.hover();
  await expect.poll(() => api.reads).toEqual(["chosen"]);
  await option.click();
  await tryIt(page).click();

  // The whole list, including items the preview left out.
  for (const [index, value] of ["Alpha", "Beta", "Gamma"].entries())
    await expect(
      page.getByLabel(`Edit item ${index + 1}`, { exact: true })
    ).toHaveValue(value);
  await expect(page).toHaveURL(/list=chosen/);
  await expect
    .poll(() => api.visits)
    .toEqual([{ label: "chosen", source: "FEATURED" }]);
  // "Open selected list" and the new URL reused the hover's load.
  expect(api.reads).toEqual(["chosen"]);
});

test("a list that fails to load can be retried, and its visit waits for it", async ({
  page,
}) => {
  const gets: Record<string, GetBehavior> = { chosen: "fail" };
  const api = await featuredApi(page, gets);
  await openDialog(page);
  await page.getByRole("radio", { name: /Chosen/ }).click();
  await tryIt(page).click();
  await expect(page.getByRole("alert")).toHaveText(
    "This list didn’t load. Check your connection and try again."
  );
  await expect(tryIt(page)).toHaveText("Try again");
  expect(api.visits).toEqual([]);

  gets.chosen = chosen;
  await tryIt(page).click();
  await expect(page.getByLabel("Edit item 3", { exact: true })).toHaveValue(
    "Gamma"
  );
  await expect
    .poll(() => api.visits)
    .toEqual([{ label: "chosen", source: "FEATURED" }]);
});

test("a list deleted after the previews loaded is removed with a notice", async ({
  page,
}) => {
  const api = await featuredApi(page, { chosen: null });
  await openDialog(page);
  await page.getByRole("radio", { name: /Chosen/ }).click();
  await tryIt(page).click();
  await expect(page.getByRole("alert")).toHaveText(
    "That list was just deleted. Choose another one."
  );
  await expect(page.getByRole("radio", { name: /Chosen/ })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Other/ })).toBeVisible();
  await expect(tryIt(page)).toBeDisabled();
  await expect(page).not.toHaveURL(/list=/);
  expect(api.visits).toEqual([]);
});

test("closing the dialog while a list loads drops the late result", async ({
  page,
}) => {
  let release!: (list: List) => void;
  const api = await featuredApi(page, {
    chosen: new Promise<List>((resolve) => {
      release = resolve;
    }),
  });
  await openDialog(page);
  await page.getByRole("radio", { name: /Chosen/ }).click();
  await tryIt(page).click();
  await expect(tryIt(page)).toHaveText("Loading list…");
  await expect(tryIt(page)).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("radio", { name: /Chosen/ })).toHaveCount(0);
  release(chosen);
  await expect.poll(() => api.reads.length).toBeGreaterThan(0);
  // Give a late apply the chance to happen before checking it didn't.
  await page.waitForTimeout(300);
  await expect(page).not.toHaveURL(/list=/);
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveCount(0);
  expect(api.visits).toEqual([]);
});

test("opening a trending list over an edited draft asks first, and Keep my list keeps it", async ({
  page,
}) => {
  const api = await featuredApi(page, { chosen });
  await page.goto("/");
  const field = page.getByLabel("Add an item to the list", { exact: true });
  for (const value of ["Mine 1", "Mine 2"]) {
    await field.fill(value);
    await field.press("Enter");
  }
  await page.getByRole("button", { name: /trending lists/i }).click();
  await page.getByRole("radio", { name: /Chosen/ }).click();
  await tryIt(page).click();
  // Nothing loads or changes until the replacement is confirmed.
  const confirm = page.getByRole("button", { name: "Replace my list" });
  await expect(confirm).toBeFocused();
  await expect(page.getByRole("alert")).toHaveText(
    "This replaces your current list (2 items). Export it first if you want to keep it."
  );
  expect(api.visits).toEqual([]);

  await page.getByRole("button", { name: "Keep my list" }).click();
  await expect(tryIt(page)).toHaveText("Open selected list");
  await expect(tryIt(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Mine 2"
  );
  await expect(page.getByLabel("Edit item 2", { exact: true })).toHaveValue(
    "Mine 1"
  );

  await page.getByRole("button", { name: /trending lists/i }).click();
  await page.getByRole("radio", { name: /Chosen/ }).click();
  await tryIt(page).click();
  await page.getByRole("button", { name: "Replace my list" }).click();
  await expect(page.getByLabel("Edit item 3", { exact: true })).toHaveValue(
    "Gamma"
  );
  await expect(page).toHaveURL(/list=chosen/);
});

test("an unchanged trending list is replaced without asking", async ({
  page,
}) => {
  await featuredApi(page, { chosen, other: { ...chosen, label: "other" } });
  await openDialog(page);
  await page.getByRole("radio", { name: /Chosen/ }).click();
  await tryIt(page).click();
  await expect(page).toHaveURL(/list=chosen/);
  await page.getByRole("button", { name: /trending lists/i }).click();
  await page.getByRole("radio", { name: /Other/ }).click();
  await tryIt(page).click();
  await expect(page).toHaveURL(/list=other/);
});

test("an unbroken trending title wraps instead of scrolling the dialog sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const long = "W".repeat(255);
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.getFeatured"
              ? [{ label: "long", title: long, itemCount: 2, preview: ["A"] }]
              : null,
        },
      },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /trending lists/i }).click();
  const option = page.getByRole("radio", { name: new RegExp(long) });
  await option.click();
  const panel = page.locator(".featuredLists-panel");
  expect(
    await panel.evaluate(
      (element) => element.scrollWidth <= element.clientWidth
    )
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
});

test("the dialog's header and open action stay on screen while the lists scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const many = Array.from({ length: 14 }, (_, index) => ({
    label: `list-${index}`,
    title: `Trending list number ${index + 1}`,
    itemCount: 30,
    preview: ["First item preview", "Second item preview"],
  }));
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    if (names.includes("listing.get")) return route.abort();
    const results = names.map((name) => ({
      result: {
        data: { json: name === "listing.getFeatured" ? many : null },
      },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /trending lists/i }).click();
  const last = page.getByRole("radio", { name: /Trending list number 14/ });
  await last.scrollIntoViewIfNeeded();
  // After the dialog's opening scale transition.
  await page.waitForTimeout(400);
  const box = await last.boundingBox();
  await last.click();
  // Selecting doesn't rewrap the option.
  expect((await last.boundingBox())?.height).toBe(box?.height);
  await expect(tryIt(page)).toHaveText("Open selected list");
  await expect(tryIt(page)).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("button", { name: "Close featured lists modal" })
  ).toBeInViewport({ ratio: 1 });

  await tryIt(page).click();
  await expect(tryIt(page)).toHaveText("Try again");
  await expect(tryIt(page)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("alert")).toBeInViewport({ ratio: 1 });
});

const trendingButton = (page: Page) =>
  page.getByRole("button", { name: "Trending lists", exact: true });

for (const width of [320, 390, 1440]) {
  test(`the Trending lists button says what it opens at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 700 });
    await featuredApi(page, { chosen });
    await page.goto("/");
    const button = trendingButton(page);
    // The visible label is the accessible name (WCAG 2.5.3).
    await expect(button).toHaveText(/^Trending( lists)?$/);
    await expect(button.locator("svg")).toHaveAttribute("aria-hidden", "true");
    await expect(button).toHaveAttribute("aria-haspopup", "dialog");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    // One line, clear of the other header controls.
    expect(box.height).toBeLessThan(50);
    for (const other of [
      page.getByRole("button", { name: "Help & Feedback", exact: true }),
      page.getByRole("switch", { name: "Dark mode" }),
    ]) {
      const otherBox = (await other.boundingBox())!;
      const apart =
        box.x + box.width <= otherBox.x ||
        otherBox.x + otherBox.width <= box.x ||
        box.y + box.height <= otherBox.y ||
        otherBox.y + otherBox.height <= box.y;
      expect(apart).toBe(true);
    }
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("radio", { name: /Chosen/ })).toBeVisible();
  });
}

// Only the flame's own animations: the button's border-colour transition on
// hover is allowed with reduced motion and would otherwise be counted.
const flameAnimations = (page: Page) =>
  page.evaluate(
    () =>
      document
        .querySelector(".featuredLists-flame")!
        .getAnimations({ subtree: true }).length
  );

test("the flame flickers on the first few arrivals until trending lists are opened", async ({
  page,
}) => {
  await featuredApi(page, { chosen });
  await page.addInitScript(() =>
    localStorage.setItem("misorter:usage-tips-dismissed:v1", "true")
  );
  for (let visit = 1; visit <= 4; visit++) {
    await page.goto("/");
    await expect(trendingButton(page)).toBeVisible();
    if (visit <= 3) {
      await expect(trendingButton(page)).toHaveAttribute("data-invite", "true");
      expect(await flameAnimations(page)).toBeGreaterThan(0);
    } else {
      await expect(trendingButton(page)).not.toHaveAttribute("data-invite");
      expect(await flameAnimations(page)).toBe(0);
    }
  }

  // Opening trending lists ends the invitation for good.
  await page.evaluate(() =>
    localStorage.removeItem("misorter:trending-invites:v1")
  );
  await page.goto("/");
  await trendingButton(page).click();
  await expect(page.getByRole("radio", { name: /Chosen/ })).toBeVisible();
  await page.goto("/");
  await expect(trendingButton(page)).not.toHaveAttribute("data-invite");
});

test("the flame stays still with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await featuredApi(page, { chosen });
  await page.goto("/");
  await expect(trendingButton(page)).toHaveAttribute("data-invite", "true");
  await trendingButton(page).hover();
  expect(await flameAnimations(page)).toBe(0);
  // The flicker runs once and ends, so counting running animations alone can
  // miss it; the computed style shows whether any rule still applies one.
  for (const part of [".featuredLists-flame", ".featuredLists-flameCore"]) {
    await expect(page.locator(`.featuredLists ${part}`)).toHaveCSS(
      "animation-name",
      "none"
    );
  }
});
