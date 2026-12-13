import { expect, test, type Page } from "@playwright/test";

type Notice = {
  id: number;
  message: string;
  type: "info" | "warning" | "error" | "success";
  expiresAt: string | null;
};

const maintenance: Notice = {
  id: 1,
  message:
    "Scheduled maintenance tonight from 10pm to 11pm UTC; sharing links may be briefly unavailable.",
  type: "warning",
  expiresAt: null,
};

/** Serves `state.notice`, holding notice requests until `state.release`. */
async function api(page: Page, state: { notice: Notice | null; hold?: true }) {
  const held: (() => void)[] = [];
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    if (names.includes("notice.getActive") && state.hold) {
      await new Promise<void>((resolve) => held.push(resolve));
    }
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "notice.getActive"
              ? state.notice
              : name === "listing.getFeatured"
                ? []
                : null,
          ...(name === "notice.getActive" &&
            state.notice?.expiresAt && {
              meta: { values: { expiresAt: ["Date"] } },
            }),
        },
      },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
  return () => held.splice(0).forEach((release) => release());
}

const banner = (page: Page) => page.locator(".notice-banner");
const stored = (page: Page) =>
  page.evaluate(() => localStorage.getItem("misorter:notice:v1"));

async function trackShifts(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { shifts: number };
    w.shifts = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
      }[]) {
        if (!entry.hadRecentInput) w.shifts += entry.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}
const shifts = (page: Page) =>
  page.evaluate(() => (window as unknown as { shifts: number }).shifts);

test("a remembered notice is on screen from the first paint, without a shift", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state: { notice: Notice | null; hold?: true } = {
    notice: maintenance,
  };
  const release = await api(page, state);
  await trackShifts(page);
  await page.goto("/");
  await expect(banner(page)).toContainText("Scheduled maintenance");
  await expect.poll(() => stored(page)).not.toBeNull();

  // The next visit: the request is slow, but the banner is already there.
  state.hold = true;
  await page.reload();
  await expect(banner(page)).toContainText("Scheduled maintenance");
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
  release();
  await expect(banner(page)).toContainText("Scheduled maintenance");
  await page.waitForTimeout(300);
  expect(await shifts(page)).toBe(0);
});

test("a remembered notice goes once the server has none, or has expired", async ({
  page,
}) => {
  const state: { notice: Notice | null } = { notice: maintenance };
  await api(page, state);
  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  await expect.poll(() => stored(page)).not.toBeNull();

  state.notice = null;
  await page.reload();
  await expect(banner(page)).toHaveCount(0);
  await expect.poll(() => stored(page)).toBeNull();

  await page.evaluate(() =>
    localStorage.setItem(
      "misorter:notice:v1",
      JSON.stringify({ message: "Old", type: "info", expiresAt: 1 })
    )
  );
  state.notice = null;
  await page.route("**/trpc/notice.getActive**", (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
});

test("a failed request keeps the remembered notice", async ({ page }) => {
  await api(page, { notice: maintenance });
  await page.goto("/");
  await expect.poll(() => stored(page)).not.toBeNull();
  await page.route("**/trpc/notice.getActive**", (route) => route.abort());
  await page.reload();
  await expect(banner(page)).toContainText("Scheduled maintenance");
});

test("long notices wrap above the compact header and stay dismissible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await api(page, {
    notice: { ...maintenance, message: "Maintenance ".repeat(40).trim() },
  });
  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  const toggle = page.getByRole("button", { name: "More options" });
  const noticeHeight = (await banner(page).boundingBox())!.height;
  const toggleTop = (await toggle.boundingBox())!.y;
  expect(toggleTop).toBeGreaterThanOrEqual(noticeHeight);

  await page.getByRole("button", { name: "Dismiss notice" }).click();
  await expect(banner(page)).toHaveCount(0);
  expect((await toggle.boundingBox())!.y).toBeCloseTo(
    toggleTop - noticeHeight,
    0
  );
});

test("a failed poll never brings back a notice the server ended", async ({
  page,
}) => {
  await page.clock.install();
  const state: { notice: Notice | null } = { notice: maintenance };
  await api(page, state);
  await page.goto("/");
  await expect.poll(() => stored(page)).not.toBeNull();
  // This visit starts with the remembered copy.
  await page.reload();
  await expect(banner(page)).toBeVisible();

  state.notice = null;
  await page.clock.runFor(61_000);
  await expect(banner(page)).toHaveCount(0);
  await expect.poll(() => stored(page)).toBeNull();

  let failures = 0;
  await page.route("**/trpc/**notice.getActive**", (route) => {
    failures++;
    return route.abort();
  });
  // The poll and its retries, with real time between them for the network
  // and for the query's (timer-scheduled) updates to reach React.
  for (let step = 0; step < 20 && failures < 4; step++) {
    await page.clock.runFor(10_000);
    await page.waitForTimeout(50);
  }
  expect(failures).toBe(4);
  await page.clock.runFor(1_000);
  await page.waitForTimeout(200);
  await expect(banner(page)).toHaveCount(0);
});

test("a notice on screen goes when it expires", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-06-01T12:00:00Z") });
  await api(page, {
    notice: { ...maintenance, expiresAt: "2026-06-01T12:00:30.000Z" },
  });
  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  await page.clock.runFor(20_000);
  await expect(banner(page)).toBeVisible();
  await page.clock.runFor(15_000);
  await expect(banner(page)).toHaveCount(0);
});

test("an unbroken notice wraps at 320px and keeps Dismiss on screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await api(page, { notice: { ...maintenance, message: "x".repeat(495) } });
  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  await expect(
    page.getByRole("button", { name: "Dismiss notice" })
  ).toBeInViewport({ ratio: 1 });
});
