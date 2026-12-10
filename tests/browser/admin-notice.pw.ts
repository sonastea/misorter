import { expect, test, type Page } from "@playwright/test";

type Sent = { path: string; input: unknown };

const existing = {
  id: 3,
  message: "Old notice",
  type: "info",
  isActive: null,
  expiresAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const dates = { createdAt: ["Date"], updatedAt: ["Date"] };

async function api(page: Page, current: typeof existing | null) {
  const sent: Sent[] = [];
  await page.route("**/trpc/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const paths = url.pathname.split("/trpc/")[1].split(",");
    const body: unknown =
      request.method() === "POST" ? request.postDataJSON() : undefined;
    const batched = url.searchParams.has("batch");
    const results = paths.map((path, index) => {
      if (request.method() === "POST") {
        const envelope = (
          batched ? (body as Record<number, unknown> | null)?.[index] : body
        ) as { json?: unknown } | null | undefined;
        sent.push({ path, input: envelope?.json });
      }
      const data =
        path === "auth.getCurrentUser"
          ? { json: { id: "admin" } }
          : path === "listing.getAllPaginated"
            ? { json: { listings: [], totalCount: 0 } }
            : path === "activity.getRecent"
              ? { json: { logs: [] } }
              : path === "notice.getCurrent"
                ? current
                  ? { json: current, meta: { values: dates, v: 1 } }
                  : { json: null }
                : path === "notice.upsert"
                  ? { json: { ...existing }, meta: { values: dates, v: 1 } }
                  : {
                      json: path === "notice.delete" ? { success: true } : null,
                    };
      return { result: { data } };
    });
    await route.fulfill({
      json: batched ? results : results[0],
    });
  });
  return sent;
}

test("the dashboard button opens the notice form and saves one notice", async ({
  page,
}, testInfo) => {
  const sent = await api(page, null);
  await page.goto("/admin/dashboard");
  await page.getByRole("button", { name: "Site notice" }).click();

  // Headless UI's dialog root has no box of its own (the panel is fixed), so
  // closing is asserted as removal rather than visibility.
  const dialog = page.getByRole("dialog", { name: "Site notice" });
  await expect(dialog.getByText("No notice is set.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Remove" })).toHaveCount(0);

  // Client-side validation blocks an empty message without a request.
  await dialog.getByRole("button", { name: "Save notice" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter a message.");
  expect(sent.filter(({ path }) => path === "notice.upsert")).toHaveLength(0);

  await dialog.getByLabel("Message").fill("  Maintenance at 9pm  ");
  await dialog.getByRole("radio", { name: "Warning" }).click();
  await dialog.getByLabel("Ends").fill("2099-01-01T21:00");
  await page.screenshot({ path: testInfo.outputPath("notice-form.png") });
  await dialog.getByRole("button", { name: "Save notice" }).click();

  await expect(dialog).toHaveCount(0);
  const upsert = sent.find(({ path }) => path === "notice.upsert");
  expect(upsert?.input).toEqual({
    message: "Maintenance at 9pm",
    type: "warning",
    startsAt: null,
    expiresAt: new Date(2099, 0, 1, 21, 0).toISOString(),
  });
});

test("new notices default to ending in a week, and presets set the end", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2030, 0, 1, 12, 0));
  await api(page, null);
  await page.goto("/admin/dashboard");
  await page.getByRole("button", { name: "Site notice" }).click();
  const dialog = page.getByRole("dialog", { name: "Site notice" });
  const ends = dialog.getByLabel("Ends");

  await expect(ends).toHaveValue("2030-01-08T12:00");

  await dialog.getByRole("button", { name: "End 3 days from now" }).click();
  await expect(ends).toHaveValue("2030-01-04T12:00");
  await dialog.getByRole("button", { name: "End 12 hours from now" }).click();
  await expect(ends).toHaveValue("2030-01-02T00:00");

  // With a start time, presets count from the start instead.
  await dialog.getByLabel("Starts").fill("2030-01-02T09:00");
  await dialog
    .getByRole("button", { name: "End 1 hour after the start" })
    .click();
  await expect(ends).toHaveValue("2030-01-02T10:00");
  await dialog
    .getByRole("button", { name: "End 1 day after the start" })
    .click();
  await expect(ends).toHaveValue("2030-01-03T09:00");
});

test("an existing notice loads into the form and can be removed after confirming", async ({
  page,
}, testInfo) => {
  const sent = await api(page, existing);
  await page.goto("/admin/dashboard");
  await page.getByRole("button", { name: "Site notice" }).click();

  const dialog = page.getByRole("dialog", { name: "Site notice" });
  await expect(dialog.getByLabel("Message")).toHaveValue("Old notice");
  await expect(dialog.getByText("Live now, until removed.")).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Info" })).toBeChecked();
  // A saved "until removed" notice keeps no end; the week default is for new ones.
  await expect(dialog.getByLabel("Ends")).toHaveValue("");
  await page.screenshot({ path: testInfo.outputPath("notice-existing.png") });

  await dialog.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(sent.map(({ path }) => path)).toContain("notice.delete");
});
