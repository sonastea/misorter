import { expect, test, type Page } from "@playwright/test";

async function api(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: { json: name === "listing.getFeatured" ? [] : null },
      },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
}

async function addItems(page: Page, values: string[]) {
  const field = page.getByLabel("Add an item to the list", { exact: true });
  for (const value of values) {
    await field.fill(value);
    await field.press("Enter");
  }
}

test("Clear list can be undone, restoring every row", async ({ page }) => {
  await api(page);
  await page.goto("/");
  await addItems(page, ["Alpha", "Bravo", "Charlie"]);
  await page.getByRole("button", { name: "Clear list", exact: true }).click();

  await expect(page.getByRole("textbox", { name: /^Edit item/ })).toHaveCount(
    0
  );
  await expect(
    page.getByRole("status").filter({ hasText: "Cleared" })
  ).toHaveText("Cleared 3 items.");
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeFocused();
  await undo.press("Enter");

  for (const [index, value] of ["Charlie", "Bravo", "Alpha"].entries())
    await expect(
      page.getByLabel(`Edit item ${index + 1}`, { exact: true })
    ).toHaveValue(value);
  await expect(
    page.getByRole("button", { name: "Clear list", exact: true })
  ).toBeFocused();
});

test("adding an item after Clear list drops the undo offer", async ({
  page,
}) => {
  await api(page);
  await page.goto("/");
  await addItems(page, ["Alpha", "Bravo"]);
  await page.getByRole("button", { name: "Clear list", exact: true }).click();
  await addItems(page, ["Delta"]);
  await expect(
    page.getByRole("button", { name: "Undo", exact: true })
  ).toHaveCount(0);
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Delta"
  );
});
