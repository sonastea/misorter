import { expect, test } from "@playwright/test";
import { mockTrpc } from "./mock-trpc";

test("a visitor can rank six songs without publishing or saving a list", async ({
  page,
}) => {
  const calls: string[] = [];
  await mockTrpc(page, ({ names }) => {
    calls.push(...names);
    return {};
  });
  await page.goto("/");
  const demo = page.getByRole("button", { name: "Try the K-pop demo" });
  const input = page.getByLabel("Add an item to the list");
  await input.fill("My song");
  await expect(demo).toBeHidden();
  await input.clear();
  await demo.click();
  const left = page.locator(".sort-leftField");
  const tour = page.getByRole("dialog");
  await expect(tour).toHaveAccessibleName("Make the list yours");
  await tour.getByRole("button", { name: "Next" }).click();
  await expect(tour).toHaveAccessibleName("Add another song");
  await tour.getByRole("button", { name: "Next" }).click();
  await expect(tour).toContainText("Press Start");
  await tour.getByRole("button", { name: "Done" }).click();
  await expect(tour).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Start", exact: true })
  ).toBeFocused();
  await expect(left).toHaveCount(0);
  await expect(page.locator(".home-listTable li")).toHaveCount(6);
  await expect(
    page.getByText("Starting creates a shareable link", { exact: false })
  ).toHaveCount(0);
  await page
    .getByLabel("Edit item 1", { exact: true })
    .fill("My favorite track");
  const start = page.getByRole("button", { name: "Start" });
  await start.click();
  await expect(left).toBeVisible();
  for (let i = 0; i < 15 && (await left.isVisible()); i++) {
    await left.click();
  }
  await expect(page.locator(".sort-resultsTable tbody tr")).toHaveCount(6);
  await expect(page.locator(".sort-resultsTable")).toContainText(
    "My favorite track"
  );
  await page.getByRole("button", { name: "Create your own list" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(page.locator(".home-listTable li")).toHaveCount(0);
  expect(calls).not.toContain("listing.create");
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) =>
        key.startsWith("misorter:sort-progress:")
      )
    )
  ).toEqual([]);
});

test("demo edits survive replay and Back, but Exit starts fresh", async ({
  page,
}) => {
  await mockTrpc(page);
  await page.goto("/");
  const demo = page.getByRole("button", { name: "Try the K-pop demo" });
  await demo.click();
  await page.getByRole("button", { name: "Skip tour" }).click();
  const first = page.getByLabel("Edit item 1", { exact: true });
  await first.fill("My favorite track");
  await page.getByRole("button", { name: "Start" }).click();
  const left = page.locator(".sort-leftField");
  await expect(left).toBeVisible();
  for (let i = 0; i < 15 && (await left.isVisible()); i++) await left.click();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".sort-gridHeader")).toContainText("Battle #1");
  await page.getByRole("button", { name: "← Back" }).click();
  await expect(first).toHaveValue("My favorite track");
  await page.getByRole("button", { name: "Exit demo" }).click();
  await expect(first).toHaveCount(0);
  await demo.click();
  await expect(first).toHaveValue("IU — Good Day");
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("button", { name: "Quick tour", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName(
    "Make the list yours"
  );
});
