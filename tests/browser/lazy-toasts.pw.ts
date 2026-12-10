import { expect, test, type Page } from "@playwright/test";

async function api(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: { data: { json: name === "listing.getFeatured" ? [] : null } },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
}

const toasterRequests = (page: Page) => {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (/\/Toaster[-.]/.test(new URL(request.url()).pathname))
      urls.push(request.url());
  });
  return urls;
};

async function renameList(page: Page, title: string) {
  await page.getByRole("button", { name: /^Edit list title:/ }).dblclick();
  await page.getByRole("textbox", { name: "Edit list title" }).fill(title);
  await page.getByRole("button", { name: "Save title" }).click();
}

test("the toaster loads with the first message, which still shows", async ({
  page,
}) => {
  await api(page);
  const requests = toasterRequests(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
  expect(requests).toEqual([]);
  await expect(page.locator("[data-sonner-toaster]")).toHaveCount(0);

  await renameList(page, "First rename");
  await expect(page.getByText("List title updated.")).toBeVisible();
  // Sonner's own live region announces it.
  await expect(
    page.getByRole("region", { name: /Notifications/ })
  ).toBeAttached();
  expect(requests).toHaveLength(1);

  await renameList(page, "Second rename");
  await expect(page.getByText("List title updated.").first()).toBeVisible();
  expect(requests).toHaveLength(1);
});

test("messages sent while the toaster is still loading all show", async ({
  page,
}) => {
  await api(page);
  // Hold the toaster's module until both messages have been sent.
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested!: () => void;
  const toasterRequested = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route(/\/Toaster[-.]/, async (route) => {
    requested();
    await held;
    await route.continue();
  });
  await page.goto("/");

  await renameList(page, "First rename");
  await toasterRequested;
  await renameList(page, "Second rename");
  await expect(page.locator("[data-sonner-toaster]")).toHaveCount(0);

  release();
  await expect(
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "List title updated." })
  ).toHaveCount(2);
});

test("without the toaster, messages fall back to an announced notice", async ({
  page,
}) => {
  await api(page);
  const requests = toasterRequests(page);
  await page.route(/\/Toaster[-.]/, (route) => route.abort());
  await page.goto("/");
  await renameList(page, "Offline rename");
  await expect(
    page.getByRole("status").filter({ hasText: "List title updated." })
  ).toBeVisible();

  // Back online, the next message loads the toaster at a fresh URL.
  await page.unroute(/\/Toaster[-.]/);
  await renameList(page, "Online rename");
  await expect(page.locator("[data-sonner-toast]")).toContainText(
    "List title updated."
  );
  expect(requests.some((url) => url.includes("retry="))).toBe(true);
});

test("on a narrow phone, toasts sit below the header and close from a 24px+ target", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.install();
  await api(page);
  await page.goto("/");
  await renameList(page, "Renamed");
  const toast = page.locator("[data-sonner-toast]").first();
  await expect(toast).toBeVisible();
  // Let it finish entering (the clock otherwise holds it, and its timeout).
  await page.clock.runFor(300);
  await expect(toast).toHaveAttribute("data-mounted", "true");
  await page.waitForTimeout(500);
  const close = toast.locator("[data-close-button]");
  const box = (await close.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(23.9);
  expect(box.height).toBeGreaterThanOrEqual(23.9);
  // Clicks just outside the drawn circle still reach it.
  expect(
    await page.evaluate(
      ({ x, y }) =>
        !!document.elementFromPoint(x, y)?.closest("[data-close-button]"),
      { x: box.x - 6, y: box.y + box.height / 2 }
    )
  ).toBe(true);
  const header = await page.evaluate(() =>
    Math.max(
      ...[
        ".featuredLists",
        ".supportForm-trigger",
        ".toggle:not(.featuredLists)",
      ].map(
        (selector) =>
          document.querySelector(selector)!.getBoundingClientRect().bottom
      )
    )
  );
  expect(box.y).toBeGreaterThanOrEqual(header);
});
