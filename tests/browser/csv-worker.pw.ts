import { expect, test, type Page } from "@playwright/test";
import { Buffer } from "node:buffer";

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

/** Over 32 KB: parsed in the worker. */
const largeCsv = (rows: number, broken?: number) =>
  Buffer.from(
    [
      "value,notes",
      ...Array.from({ length: rows }, (_, index) =>
        index + 2 === broken
          ? `"Song ${index + 1},unclosed`
          : `Song ${index + 1},"Notes for song ${index + 1}, with a comma and some padding text"`
      ),
    ].join("\n")
  );

const workerRequests = (page: Page) => {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("parse.worker")) urls.push(request.url());
  });
  return urls;
};

async function chooseFile(page: Page, buffer: Buffer, name = "Songs.csv") {
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page
    .getByLabel("List file")
    .setInputFiles({ name, mimeType: "text/csv", buffer });
}

test("a large CSV previews and imports through the worker", async ({
  page,
}) => {
  await api(page);
  const requests = workerRequests(page);
  await page.goto("/");
  await chooseFile(page, largeCsv(1000));
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "Song 1"
  );
  expect(requests.length).toBeGreaterThan(0);
  await expect(page.getByText("Unused columns: 2: notes.")).toBeVisible();
  await page.getByRole("button", { name: "Import 1,000 items" }).click();
  await expect(
    page.getByRole("navigation", { name: "Pages of items" }).getByRole("status")
  ).toHaveText("1–50 of 1,000");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Song 1"
  );
});

test("CSV diagnostics from the worker match the main thread", async ({
  page,
}) => {
  await api(page);
  const requests = workerRequests(page);
  await page.goto("/");
  await chooseFile(page, largeCsv(900, 700));
  await expect(
    page.getByText(
      "Malformed CSV near record 700. Check quotes and separators."
    )
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Import", exact: true })
  ).toBeDisabled();
  expect(requests.length).toBeGreaterThan(0);
});

declare global {
  interface Window {
    /** Worker responses held back from the page (see holdWorkerResponses). */
    __heldWorkerResponses: number;
    __releaseWorkerResponses: () => void;
  }
}

/**
 * Holds every message a Worker sends to the page until released, so a parse
 * result provably arrives after whatever the test does in between.
 */
async function holdWorkerResponses(page: Page) {
  await page.addInitScript(() => {
    const native = Object.getOwnPropertyDescriptor(
      Worker.prototype,
      "onmessage"
    )!;
    const held: (() => void)[] = [];
    window.__heldWorkerResponses = 0;
    window.__releaseWorkerResponses = () => {
      held.splice(0).forEach((deliver) => deliver());
    };
    Object.defineProperty(Worker.prototype, "onmessage", {
      configurable: true,
      get() {
        return native.get!.call(this);
      },
      set(listener: ((event: MessageEvent) => void) | null) {
        native.set!.call(
          this,
          listener &&
            ((event: MessageEvent) => {
              window.__heldWorkerResponses++;
              held.push(() => listener.call(this, event));
            })
        );
      },
    });
  });
}

test("an option change while the worker parses drops the stale result", async ({
  page,
}) => {
  await api(page);
  await holdWorkerResponses(page);
  await page.goto("/");
  await chooseFile(page, largeCsv(900));
  // The CSV parse has finished in the worker, but its result is held.
  await page.waitForFunction(() => window.__heldWorkerResponses === 1);

  await page.getByRole("radio", { name: "Text", exact: true }).click();
  // As text, the header line is an item too.
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "value,notes"
  );
  await expect(
    page.getByRole("button", { name: "Import 901 items" })
  ).toBeVisible();

  // The CSV result (900 items, "Song 1" first) arrives last and is dropped.
  await page.evaluate(() => window.__releaseWorkerResponses());
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(resolve))
  );
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "value,notes"
  );
  await expect(
    page.getByRole("button", { name: "Import 901 items" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Import 900 items" })
  ).toHaveCount(0);
});

test("without the worker, large CSV still parses on the main thread", async ({
  page,
}) => {
  await api(page);
  await page.route("**/*parse.worker*", (route) => route.abort());
  await page.goto("/");
  await chooseFile(page, largeCsv(1000));
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "Song 1"
  );
  await expect(
    page.getByRole("button", { name: "Import 1,000 items" })
  ).toBeEnabled();
});

const smallCsv = Buffer.from("value\nAlpha\nBravo\n");

test("a CSV chosen after going offline still reads once Import has opened", async ({
  page,
  context,
}) => {
  await api(page);
  const reader = page.waitForResponse((response) =>
    response.url().includes("csv-parse")
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  // The dialog loads the CSV reader before any CSV is chosen.
  await reader;
  await context.setOffline(true);
  await page.getByLabel("List file").setInputFiles({
    name: "Small.csv",
    mimeType: "text/csv",
    buffer: smallCsv,
  });
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "Alpha"
  );
  await expect(
    page.getByRole("button", { name: "Import 2 items" })
  ).toBeEnabled();
  await context.setOffline(false);
});

test("a CSV reader that can't load says so, and Try again reads the file", async ({
  page,
}) => {
  await api(page);
  await page.route("**/*csv-parse*", (route) => route.abort());
  await page.route("**/*parse.worker*", (route) => route.abort());
  await page.goto("/");
  await chooseFile(page, smallCsv, "Small.csv");
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t load the CSV reader. Check your connection and try again."
  );
  await expect(page.getByText("This couldn't be read as a list:")).toHaveCount(
    0
  );
  await page.unroute("**/*csv-parse*");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "Alpha"
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
});
