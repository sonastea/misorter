import { expect, test, type Page } from "@playwright/test";

const values = (count: number) =>
  Array.from({ length: count }, (_, index) => `Item ${index + 1}`);

async function api(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const results = names.map((name) => ({
      result: {
        data: {
          json:
            name === "listing.create"
              ? { label: "big", title: "Big", items: [] }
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
  await page.addInitScript(() =>
    localStorage.setItem("misorter:sort-shortcut-tips-dismissed:v1", "true")
  );
}

async function importList(page: Page, items: string[], decisions?: string) {
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("Paste list").fill(
    JSON.stringify({
      format: "misorter-list",
      version: decisions ? 2 : 1,
      title: "Big",
      items: items.map((value) => ({ value })),
      ...(decisions && { progress: { decisions } }),
    })
  );
  await page
    .getByRole("button", { name: `Import ${items.length} items` })
    .click();
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test("the editor pages long lists and keeps focus, edits and actions in reach", async ({
  page,
}) => {
  await api(page);
  await page.goto("/");
  await importList(page, values(120));

  const editors = page.getByRole("textbox", { name: /^Edit item \d+$/ });
  const pager = page.getByRole("navigation", { name: "Pages of items" });
  const status = pager.getByRole("status");
  await expect(editors).toHaveCount(50);
  await expect(status).toHaveText("1–50 of 120");
  await expect(button(page, "Start")).toBeVisible();
  await expect(button(page, "Reset")).toBeVisible();

  await pager.getByRole("button", { name: "Next items" }).click();
  await expect(page.getByLabel("Edit item 51", { exact: true })).toHaveValue(
    "Item 51"
  );
  const next = pager.getByRole("button", { name: "Next items" });
  await next.click();
  await expect(status).toHaveText("101–120 of 120");
  await expect(editors).toHaveCount(20);
  // The last page keeps its button focusable, so focus isn't lost.
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await next.press("Enter");
  await expect(next).toBeFocused();
  await expect(status).toHaveText("101–120 of 120");

  const editor = page.getByLabel("Edit item 101", { exact: true });
  await editor.focus();
  await editor.evaluate((element: HTMLTextAreaElement) =>
    element.setSelectionRange(element.value.length, element.value.length)
  );
  await editor.pressSequentially("!");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("Item 101!");

  // Removing every row on the last page moves to the one before it.
  for (let removed = 0; removed < 20; removed++) {
    await button(page, "Remove item 101").click();
  }
  await expect(status).toHaveText("51–100 of 100");
  await expect(button(page, "Remove item 100")).toBeFocused();

  // New items go first, and the editor shows them.
  const add = page.getByRole("textbox", { name: "Add an item to the list" });
  await add.fill("Newest");
  await add.press("Enter");
  await expect(status).toHaveText("1–50 of 101");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Newest"
  );
});
