import { expect, test, type FileChooser, type Page } from "@playwright/test";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";

const native = (title: string, values: string[]) =>
  JSON.stringify({
    format: "misorter-list",
    version: 1,
    title,
    items: values.map((value) => ({ value })),
  });

async function sourceRoutes(page: Page) {
  await page.route("**/trpc/**", async (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split("/trpc/")[1].split(",");
    const input: unknown = JSON.parse(url.searchParams.get("input") ?? "{}");
    const inputs = (
      url.searchParams.has("batch") ? input : { "0": input }
    ) as Record<string, { json?: { label?: string } }>;
    const fresh = {
      label: "fresh",
      title: "Local title",
      items: [{ value: "Beta" }, { value: "Gamma" }],
    };
    const results = names.map((name, index) => ({
      result: {
        data: {
          json:
            name === "listing.get"
              ? inputs[String(index)]?.json?.label === "fresh"
                ? fresh
                : {
                    label: "source",
                    title: "Original",
                    items: [{ value: "Zulu" }, { value: "Alpha" }],
                  }
              : name === "listing.create"
                ? fresh
                : name.includes("featured") || name.includes("Featured")
                  ? []
                  : null,
        },
      },
    }));
    await route.fulfill({
      json: url.searchParams.has("batch") ? results : results[0],
    });
  });
}

/** Typed text previews on its own after a short pause. */
async function preview(page: Page, title: string, values: string[]) {
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("Paste list").fill(native(title, values));
}

/** "Import 2 items" or "Add 2 items". */
const applyButton = (page: Page) =>
  page.getByRole("button", { name: /^(Import|Add)( [\d,]+ items?)?$/ });
const listTitle = (page: Page) =>
  page.getByLabel("List title", { exact: true });

async function exportList(page: Page, sorting = false) {
  await page
    .getByRole("button", {
      name: sorting ? "Export input list" : "Export list",
      exact: true,
    })
    .click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON" }).click();
  const file = await download;
  const path = await file.path();
  if (!path) throw new Error("Download missing");
  const text = await readFile(path, "utf8");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  return {
    text,
    name: file.suggestedFilename(),
    document: JSON.parse(text) as { title: string; items: { value: string }[] },
  };
}

test("manual edits use creation preflight and title saves preserve whitespace", async ({
  page,
}) => {
  await sourceRoutes(page);
  const creates: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("listing.create") &&
      !request.url().includes("listing.createVisit")
    )
      creates.push(request.postData() ?? "");
  });
  await page.goto("/");
  await preview(page, "Draft", ["Zulu", "Alpha"]);
  await applyButton(page).click();
  await page.getByLabel("Edit item 1", { exact: true }).fill(" ");
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  await expect(
    page.getByText("Enter a nonblank value.", { exact: true })
  ).toBeVisible();
  expect(creates).toEqual([]);
  await page.getByLabel("Edit item 1", { exact: true }).fill("Zulu");
  await page.getByText("Draft", { exact: true }).dblclick();
  await page.getByLabel("Edit list title").fill("x".repeat(256));
  await page.getByRole("button", { name: "Save title" }).click();
  await expect(
    page.getByText("Title must contain at most 255 Unicode code points.")
  ).toBeVisible();
  await page.getByLabel("Edit list title").fill("  Exact 🎵  ");
  await page.getByRole("button", { name: "Save title" }).click();
  const exported = await exportList(page);
  expect(exported.document.title).toBe("  Exact 🎵  ");
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  await expect(page).toHaveURL(/list=fresh/);
  expect(creates).toHaveLength(1);
  expect(creates[0]).toContain("  Exact 🎵  ");
});

test("clipboard copies the selected export format and recovers from a denied write", async ({
  page,
  context,
}) => {
  await sourceRoutes(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await preview(page, "Clipboard list", ["Zulu", "=1+1"]);
  await applyButton(page).click();
  await page.getByRole("button", { name: "Export list", exact: true }).click();
  const copyButton = page.getByRole("button", {
    name: "Copy to clipboard",
    exact: true,
  });
  const copyPosition = await copyButton.boundingBox();
  await copyButton.click();
  await expect(page.getByRole("status")).toHaveText(
    "JSON copied to clipboard."
  );
  expect(await copyButton.boundingBox()).toEqual(copyPosition);
  expect(
    JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
  ).toEqual({
    format: "misorter-list",
    version: 1,
    title: "Clipboard list",
    items: [{ value: "Zulu" }, { value: "=1+1" }],
  });
  await page.getByLabel("Export format").selectOption("csv");
  await expect(
    page.getByText("JSON copied to clipboard.", { exact: true })
  ).toHaveCount(0);
  await copyButton.click();
  await expect(
    page.getByText("CSV copied to clipboard.", { exact: true })
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "title,value\r\nClipboard list,Zulu\r\nClipboard list,'=1+1\r\n"
  );
  await page.getByLabel("Export format").selectOption("text");
  await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (text: string) => {
      navigator.clipboard.writeText = write;
      throw new DOMException(`Denied ${text.length} bytes`, "NotAllowedError");
    };
  });
  await copyButton.click();
  await expect(page.getByRole("alert")).toContainText("Could not copy");
  await expect(copyButton).toBeEnabled();
  await copyButton.click();
  await expect(page.getByRole("status")).toHaveText(
    "Plain text copied to clipboard."
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "Zulu\n=1+1\n"
  );
});

test("CSV mapping, conflicting title repair and actual spreadsheet/text downloads", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page
    .getByLabel("Paste list")
    .fill("title,name,item\nOne,unused,Alpha\nTwo,unused,Beta");
  await page.getByRole("radio", { name: "CSV", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Choose the column");
  await page.getByLabel("Item column", { exact: true }).selectOption("2");
  await expect(page.getByRole("alert")).toContainText("different titles");
  await expect(applyButton(page)).toBeDisabled();
  await listTitle(page).fill("Chosen");
  await page.getByRole("textbox", { name: /^Item 2 / }).fill("=SUM(1)");
  await applyButton(page).click();
  await page.getByRole("button", { name: "Export list", exact: true }).click();
  await page.getByLabel("Export format").selectOption("csv");
  await expect(
    page.getByRole("status").filter({ hasText: "apostrophe" })
  ).toContainText("apostrophe");
  const csvDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV" }).click();
  const csv = await csvDownload;
  expect(csv.suggestedFilename()).toBe("Chosen.csv");
  expect(await readFile((await csv.path())!, "utf8")).toBe(
    "title,value\r\nChosen,Alpha\r\nChosen,'=SUM(1)\r\n"
  );
  await page.getByLabel("Export format").selectOption("text");
  await expect(
    page.getByText("Items only; title not included.", { exact: true })
  ).toBeVisible();
  const txtDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download TXT" }).click();
  const txt = await txtDownload;
  expect(txt.suggestedFilename()).toBe("Chosen.txt");
  expect(await readFile((await txt.path())!, "utf8")).toBe("Alpha\n=SUM(1)\n");
});

test("plain text options preserve commas, reparse at once and refuse multiline TXT", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("Paste list").fill("- Alpha, Beta\n\n2. Gamma");
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "- Alpha, Beta"
  );
  await expect(
    page.getByRole("status").filter({ hasText: "blank line" })
  ).toContainText("1 blank line");
  await page.getByLabel("Remove list markers").check();
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "Alpha, Beta"
  );
  await page.getByRole("textbox", { name: /^Item 2 / }).fill("Gamma\nDelta");
  await applyButton(page).click();
  await page.getByRole("button", { name: "Export list", exact: true }).click();
  await page.getByLabel("Export format").selectOption("text");
  await expect(page.getByRole("alert")).toContainText("Choose JSON or CSV");
  await expect(
    page.getByRole("button", { name: "Download TXT" })
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Copy to clipboard" })
  ).toBeDisabled();
  await page.getByLabel("Export format").selectOption("csv");
  await expect(
    page.getByRole("button", { name: "Download CSV" })
  ).toBeEnabled();
});

test("CSV header and mapping options stay usable on mobile in both themes", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("List file").setInputFiles({
    name: "Songs.csv",
    mimeType: "",
    buffer: Buffer.from("Zulu,first\nAlpha,second"),
  });
  await page.getByLabel("Use first row as column headers").uncheck();
  await page.getByLabel("Item column", { exact: true }).selectOption("0");
  await expect(listTitle(page)).toHaveValue("Songs");
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "Zulu"
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (theme) => document.documentElement.setAttribute("data-theme", theme),
      theme
    );
    expect(
      await page
        .getByRole("dialog")
        .evaluate((dialog) => dialog.scrollWidth <= window.innerWidth)
    ).toBe(true);
    await expect(page.getByLabel("Item column", { exact: true })).toBeVisible();
  }
});

test("changing parser options drops a pending file read", async ({ page }) => {
  await sourceRoutes(page);
  await page.goto("/");
  // Every file read waits; releasing them newest first means a stale read
  // finishes last and would win if it were not dropped.
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    const releases: (() => Promise<void>)[] = [];
    Object.assign(window, {
      pendingReads: () => releases.length,
      releaseNewestFirst: async () => {
        for (const release of releases.splice(0).reverse()) await release();
      },
    });
    File.prototype.arrayBuffer = function () {
      return new Promise((resolve) =>
        releases.push(async () => resolve(await original.call(this)))
      );
    };
  });
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("List file").setInputFiles({
    name: "Songs.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("value\nOld"),
  });
  await expect(
    page.getByRole("status").filter({ hasText: "Reading…" })
  ).toBeVisible();
  await page.getByRole("radio", { name: "Text", exact: true }).click();
  await page.waitForFunction(
    () =>
      (window as unknown as { pendingReads: () => number }).pendingReads() === 2
  );
  await page.evaluate(() =>
    (
      window as unknown as { releaseNewestFirst: () => Promise<void> }
    ).releaseNewestFirst()
  );
  // Read as text, the header line is an item too; as CSV it would not be.
  await expect(page.getByRole("textbox", { name: /^Item / })).toHaveCount(2);
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "value"
  );
  await expect(listTitle(page)).toHaveValue("Songs");

  await page.getByRole("button", { name: "Clear source" }).click();
  await page.getByLabel("Paste list").fill("- New");
  await page.getByLabel("Remove list markers").check();
  await expect(page.getByRole("textbox", { name: /^Item 1 / })).toHaveValue(
    "New"
  );
  await expect(listTitle(page)).toHaveValue("misorter");
  await expect(applyButton(page)).toBeEnabled();
});

test("visible file picker opens and previews a selected JSON file", async ({
  page,
}) => {
  await sourceRoutes(page);
  // Listen before the page loads: with waitForEvent right before the key
  // press, a slow runner could open the chooser before Playwright started
  // intercepting it, so the event never arrived.
  const chooserPromise = new Promise<FileChooser>((resolve) =>
    page.once("filechooser", resolve)
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  const picker = page.getByRole("button", { name: "Choose file" });
  await expect(picker).toBeVisible();
  await picker.focus();
  await page.keyboard.press("Enter");
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "my-list.json",
    mimeType: "application/json",
    buffer: Buffer.from(native("Selected file", ["First", "Second"])),
  });
  await expect(page.getByText("my-list.json", { exact: true })).toBeVisible();
  await expect(listTitle(page)).toHaveValue("Selected file");
  await expect(applyButton(page)).toBeEnabled();
});

test("anonymous loaded-feature offline import, repair, keyboard focus and latest typed/pasted download", async ({
  page,
  context,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await expect(
    page.getByRole("button", { name: "Import list", exact: true })
  ).toBeVisible();
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/listing\.(create|get|createVisit)(?=,|\?)/.test(request.url()))
      requests.push(request.url());
  });
  // First use needs connectivity; loaded modules remain local in this document.
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await expect(page.getByLabel("Paste list")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Export list", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByRole("alert")).toContainText(
    "Include at least one item"
  );
  await expect(
    page.getByRole("button", { name: "Download JSON" })
  ).toBeDisabled();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await preview(page, " ../Local ", ["Zulu", "", "Zulu"]);
  await expect(applyButton(page)).toBeDisabled();
  await expect(
    page.getByRole("textbox", { name: /^Item 2 / })
  ).toHaveAccessibleDescription("Enter a nonblank value.");
  await expect(page.getByText("· 1 to fix")).toBeVisible();
  await page
    .getByRole("textbox", { name: /^Item 2 / })
    .fill("line one\nline two");
  await applyButton(page).click();
  await expect(
    page.getByLabel("Add an item to the list", { exact: true })
  ).toBeFocused();
  await page.evaluate(() => navigator.clipboard.writeText("pasted\nvalue"));
  await page.getByLabel("Edit item 1", { exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+V");
  await page.getByLabel("Edit item 1", { exact: true }).press("End");
  await page.getByLabel("Edit item 1", { exact: true }).pressSequentially("!");
  const output = await exportList(page);
  expect(output.document).toEqual({
    format: "misorter-list",
    version: 1,
    title: " ../Local ",
    items: [
      { value: "pasted\nvalue!" },
      { value: "line one\nline two" },
      { value: "Zulu" },
    ],
  });
  expect(output.name).toBe("-Local.misorter.json");
  expect(output.text.endsWith("\n")).toBe(true);
  expect(requests).toEqual([]);
});

test("loaded route cancels safely, rejects malformed input and detaches same-length replacement", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/?list=source&code=keep");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  const sourceEditor = await page
    .getByLabel("Edit item 1", { exact: true })
    .elementHandle();
  await page
    .getByLabel("Add an item to the list", { exact: true })
    .fill("Pending input");
  const historyLength = await page.evaluate(() => history.length);
  await preview(page, "Replacement", ["Beta", "Gamma"]);
  await expect(listTitle(page)).toHaveValue("Replacement");
  // A broken source keeps the last good preview, but it can't be imported.
  await page.getByLabel("Paste list").fill("{");
  await expect(page.getByRole("alert")).toContainText("Invalid JSON");
  await expect(listTitle(page)).toHaveValue("Replacement");
  await expect(applyButton(page)).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/list=source/);
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await expect(
    page.getByRole("button", { name: "Import list", exact: true })
  ).toBeFocused();
  await preview(page, "Replacement", ["Beta", "Gamma"]);
  await applyButton(page).click();
  await expect(page).toHaveURL(/\?code=keep$/);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  await expect(
    page.getByLabel("Add an item to the list", { exact: true })
  ).toHaveValue("");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Beta"
  );
  // A same-count replacement must replace the keyed row identity, not reuse it.
  expect(await sourceEditor?.evaluate((element) => element.isConnected)).toBe(
    false
  );
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") mutations.push(request.url());
  });
  await page.getByText("Replacement", { exact: true }).dblclick();
  await page.getByLabel("Edit list title").fill("Canceled title");
  await page.getByRole("button", { name: "Cancel edit" }).click();
  await page.getByText("Replacement", { exact: true }).dblclick();
  await page.getByLabel("Edit list title").fill("Local title");
  await page.getByRole("button", { name: "Save title" }).click();
  expect((await exportList(page)).document.title).toBe("Local title");
  expect(mutations).toEqual([]);
  const creation = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().includes("listing.create")
  );
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  const payload = (await creation).postDataJSON() as Record<
    string,
    { json: unknown }
  >;
  expect(payload["0"].json).toEqual({
    title: "Local title",
    items: [{ value: "Beta" }, { value: "Gamma" }],
  });
  await expect(page).toHaveURL(/list=fresh/);
  expect((await exportList(page, true)).document).toMatchObject({
    title: "Local title",
    items: [{ value: "Beta" }, { value: "Gamma" }],
  });
  // Reload exercises retrieval by the new URL label, outside the seeded cache.
  // The intercepted response proves frontend wiring, not database persistence.
  const retrieval = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname.includes("listing.get") &&
      (url.searchParams.get("input") ?? "").includes('"label":"fresh"')
    );
  });
  await page.reload();
  await retrieval;
  await expect(page).toHaveURL(/list=fresh/);
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Beta"
  );
  await expect(page.getByLabel("Edit item 2", { exact: true })).toHaveValue(
    "Gamma"
  );
  expect((await exportList(page)).document).toEqual({
    format: "misorter-list",
    version: 1,
    title: "Local title",
    items: [{ value: "Beta" }, { value: "Gamma" }],
  });
});

test("append preserves current title/order and duplicates while detaching the source", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  const sourceEditor = await page
    .getByLabel("Edit item 1", { exact: true })
    .elementHandle();
  await preview(page, "", ["Zulu", "Delta"]);
  await page.getByRole("radio", { name: "Add to list" }).click();
  await page.getByRole("button", { name: "Add 2 items", exact: true }).click();
  await expect(page).toHaveURL(/http:\/\/127\.0\.0\.1:\d+\/$/);
  // Existing rows keep their identity while imported duplicate rows are added.
  expect(await sourceEditor?.evaluate((element) => element.isConnected)).toBe(
    true
  );
  expect((await exportList(page)).document).toEqual({
    format: "misorter-list",
    version: 1,
    title: "Original",
    items: [
      { value: "Zulu" },
      { value: "Alpha" },
      { value: "Zulu" },
      { value: "Delta" },
    ],
  });
});

test("a deferred file read cannot overwrite a newer source or a reopened dialog", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    const releases: (() => Promise<void>)[] = [];
    Object.assign(window, {
      releaseReads: async () => {
        await Promise.all(releases.splice(0).map((release) => release()));
        await new Promise(requestAnimationFrame);
      },
    });
    File.prototype.arrayBuffer = function () {
      return new Promise((resolve) =>
        releases.push(async () => {
          resolve(await original.call(this));
        })
      );
    };
  });
  const oldFile = {
    name: "old.json",
    mimeType: "application/json",
    buffer: Buffer.from(native("Old", ["Old item"])),
  };
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("List file").setInputFiles(oldFile);
  await expect(
    page.getByRole("status").filter({ hasText: "Reading…" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear source" }).click();
  await page.getByLabel("Paste list").fill(native("New", ["New item"]));
  await expect(listTitle(page)).toHaveValue("New");
  await page.evaluate(() =>
    (window as unknown as { releaseReads: () => Promise<void> }).releaseReads()
  );
  await expect(listTitle(page)).toHaveValue("New");
  await page.getByLabel("List file").setInputFiles(oldFile);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await preview(page, "Reopened", ["Kept"]);
  await expect(listTitle(page)).toHaveValue("Reopened");
  await page.evaluate(() =>
    (window as unknown as { releaseReads: () => Promise<void> }).releaseReads()
  );
  await expect(listTitle(page)).toHaveValue("Reopened");
});

test("exports during and after sorting retain input order rather than ranking", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.route("https://id.twitch.tv/**", (route) =>
    route.fulfill({ status: 401, json: { status: 401 } })
  );
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  expect((await exportList(page, true)).document.items).toEqual([
    { value: "Zulu" },
    { value: "Alpha" },
  ]);
  await page.getByText("Alpha", { exact: true }).click();
  await expect(
    page.getByRole("cell", { name: "Alpha", exact: true })
  ).toBeVisible();
  const rows = page.getByRole("row");
  await expect(rows.nth(1)).toContainText("Alpha");
  expect((await exportList(page, true)).document.items).toEqual([
    { value: "Zulu" },
    { value: "Alpha" },
  ]);
});

test("sort utilities stay reachable on mobile in both themes", async ({
  page,
  context,
}) => {
  await sourceRoutes(page);
  await page.route("https://id.twitch.tv/oauth2/validate", (route) =>
    route.fulfill({ json: { user_id: "broadcaster" } })
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/?list=source");
  await context.addCookies([
    {
      name: "Authorization",
      value: "Bearer test-token",
      url: new URL("/", page.url()).href,
    },
  ]);
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  const actions = page.getByRole("group", { name: "List actions" });
  const poll = actions.getByRole("button", { name: "Create a twitch poll" });
  const share = actions.getByRole("button", {
    name: "Share a direct link to this list",
  });
  const exportButton = actions.getByRole("button", {
    name: "Export input list",
  });
  // Last in the row with a mouse or trackpad; touch screens hide it.
  const shortcuts = actions.getByRole("button", {
    name: "Keyboard shortcuts",
  });
  await expect(poll).toBeVisible();

  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (value) => document.documentElement.setAttribute("data-theme", value),
      theme
    );
    for (const control of [poll, share, exportButton]) {
      const bounds = await control.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
    const mobileGrid = await page.locator(".sort-container").boundingBox();
    const first = await poll.boundingBox();
    const last = await shortcuts.boundingBox();
    expect(mobileGrid).not.toBeNull();
    expect(first).not.toBeNull();
    expect(last).not.toBeNull();
    expect(
      Math.abs(
        (first!.x + last!.x + last!.width) / 2 -
          (mobileGrid!.x + mobileGrid!.width / 2)
      )
    ).toBeLessThan(1);
    await poll.click();
    const panel = page.locator(".sort-pollPanel");
    await expect(panel).toBeVisible();
    const bounds = await panel.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
    await page.keyboard.press("Escape");
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  // Closing the poll restores focus and can scroll during the resize. Wait
  // for the desktop layout before comparing viewport-relative positions.
  await expect(page.locator(".sort-pollPanel")).toBeHidden();
  await expect(async () => {
    const header = await page.locator(".sort-gridHeader").boundingBox();
    const toolbar = await actions.boundingBox();
    const choice = await page.locator(".sort-leftField").boundingBox();
    const desktopGrid = await page.locator(".sort-container").boundingBox();
    const first = await poll.boundingBox();
    const last = await shortcuts.boundingBox();
    const back = await page.locator(".sort-back").boundingBox();
    expect(header).not.toBeNull();
    expect(toolbar).not.toBeNull();
    expect(choice).not.toBeNull();
    expect(desktopGrid).not.toBeNull();
    expect(first).not.toBeNull();
    expect(last).not.toBeNull();
    expect(back).not.toBeNull();
    expect(toolbar!.y).toBeLessThan(choice!.y);
    expect(toolbar!.y).toBeLessThan(header!.y + header!.height);
    expect(
      Math.abs(toolbar!.y + toolbar!.height / 2 - (back!.y + back!.height / 2))
    ).toBeLessThan(1);
    expect(
      Math.abs(
        (first!.x + last!.x + last!.width) / 2 -
          (desktopGrid!.x + desktopGrid!.width - toolbar!.width / 2)
      )
    ).toBeLessThan(1);
  }).toPass({ timeout: 5_000 });

  await share.focus();
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    page.url()
  );
  await exportButton.focus();
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("dialog", { name: "Export input list" })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exportButton).toBeFocused();
  await expect(page.getByText("Battle #1")).toBeVisible();
});

test("large mobile previews are paginated and remain usable in both themes", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await preview(
    page,
    "Large",
    Array.from({ length: 1000 }, (_, index) => `Item ${index}`)
  );
  await expect(
    page.getByRole("navigation", { name: "Pages of items" }).getByRole("status")
  ).toHaveText("1–50 of 1,000");
  await expect(page.getByRole("textbox", { name: /^Item / })).toHaveCount(50);
  await page.getByRole("button", { name: "Next items" }).click();
  await expect(page.getByRole("textbox", { name: /^Item 51 / })).toHaveValue(
    "Item 50"
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (theme) => document.documentElement.setAttribute("data-theme", theme),
      theme
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
    await expect(applyButton(page)).toBeEnabled();
  }
});

test("file import checks size before reading and preserves source row references after removal", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.size > 1_048_576) throw new Error("Oversized file was read");
      return original.call(this);
    };
  });
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  const sampleDownload = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download an example file" }).click();
  const sample = await sampleDownload;
  expect(sample.suggestedFilename()).toBe("twice-this-is-for.misorter.json");
  expect(await readFile((await sample.path())!, "utf8")).toBe(
    await readFile("public/examples/twice-this-is-for.misorter.json", "utf8")
  );
  const schema = await page.request.get(
    "/schemas/misorter-list-v1.schema.json"
  );
  expect(schema.ok()).toBe(true);
  expect(await schema.json()).toEqual(
    JSON.parse(
      await readFile("public/schemas/misorter-list-v1.schema.json", "utf8")
    )
  );
  await page.getByLabel("List file").setInputFiles({
    name: "large.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(1_048_577, " "),
  });
  await expect(page.getByRole("alert")).toContainText(
    "Choose a file at most 1 MiB"
  );
  await page.getByLabel("List file").setInputFiles({
    name: "valid.json",
    mimeType: "",
    buffer: Buffer.from(
      native("From file", ["Remove", "Kept\nmultiline", "Kept\nmultiline"])
    ),
  });
  await page
    .getByRole("button", { name: "Remove item 1", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Item 1 (source items[1])", exact: true })
  ).toHaveValue("Kept\nmultiline");
  await expect(
    page.getByText("2 items · 1 duplicate", { exact: true })
  ).toBeVisible();
  await applyButton(page).click();
  expect((await exportList(page)).document.items).toEqual([
    { value: "Kept\nmultiline" },
    { value: "Kept\nmultiline" },
  ]);
});

test("source-only validation errors remain visible and block application", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await preview(
    page,
    "Too many",
    Array.from({ length: 1001 }, () => "Item")
  );
  await expect(page.getByRole("alert")).toContainText("at most 1,000 items");
  await expect(applyButton(page)).toBeDisabled();
  const unknownField =
    '{"format":"misorter-list","version":1,"title":"List","items":[{"value":"Kept"}],"label":"source"}';
  await page.getByLabel("Paste list").fill(unknownField);
  await listTitle(page).fill("Edited");
  await expect(page.getByRole("alert")).toContainText("label");
  await expect(applyButton(page)).toBeDisabled();
  await expect(page.getByLabel("Paste list")).toHaveValue(unknownField);
});

test("title edits stay local and fork on start, and dialog focus stays contained", async ({
  page,
}) => {
  await sourceRoutes(page);
  let release: () => void = () => {
    throw new Error("Create did not begin");
  };
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await page
    .getByRole("button", { name: "Edit list title: Original", exact: true })
    .dblclick();
  await page
    .getByLabel("Edit list title", { exact: true })
    .fill("Saving title");
  await page.getByRole("button", { name: "Save title" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Saving title"
  );
  await page.getByRole("button", { name: "Import list", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Import list" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).focus();
  await page.keyboard.press("Tab");
  expect(
    await page
      .getByRole("dialog")
      .evaluate((dialog) => dialog.contains(document.activeElement))
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Import list", exact: true })
  ).toBeFocused();
  await page.route("**/trpc/listing.create?**", async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.fulfill({
      json: [
        {
          result: {
            data: {
              json: {
                label: "fresh",
                title: "Saving title",
                items: [{ value: "Zulu" }, { value: "Alpha" }],
              },
            },
          },
        },
      ],
    });
  });
  const creating = page.waitForRequest((request) =>
    request.url().includes("listing.create?")
  );
  await page
    .getByRole("button", { name: "Start ranking", exact: true })
    .click();
  expect((await creating).postData()).toContain("Saving title");
  await expect(page.locator(".sort-gridHeader")).toContainText("Battle #1");
  await expect(
    page.getByRole("button", { name: "Share a direct link to this list" })
  ).toBeDisabled();
  await page.locator(".sort-leftField").click();
  await expect(
    page.getByRole("table", { name: "Ranking results" })
  ).toBeVisible();
  release();
  await expect(page).toHaveURL(/list=fresh/);
  await expect(
    page.getByRole("table", { name: "Ranking results" })
  ).toBeVisible();
});

test("failed download is retryable, releases object URLs and leaves the draft intact", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await preview(page, "Download", ["Kept"]);
  await applyButton(page).click();
  await page.clock.install();
  await page.evaluate(() => {
    const originalClick = HTMLAnchorElement.prototype.click;
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const urls = { created: [] as string[], revoked: [] as string[] };
    Object.assign(window, { downloadUrls: urls });
    URL.createObjectURL = function (blob) {
      const url = originalCreate(blob);
      urls.created.push(url);
      return url;
    };
    URL.revokeObjectURL = function (url) {
      urls.revoked.push(url);
      originalRevoke(url);
    };
    HTMLAnchorElement.prototype.click = function () {
      HTMLAnchorElement.prototype.click = originalClick;
      throw new Error("Controlled download failure");
    };
  });
  await page.getByRole("button", { name: "Export list", exact: true }).click();
  await page.getByRole("button", { name: "Download JSON" }).click();
  await expect(page.getByRole("alert")).toContainText("Try downloading again");
  const retry = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON" }).click();
  const download = await retry;
  expect(await readFile((await download.path())!, "utf8")).toContain(
    '"value": "Kept"'
  );
  await page.clock.fastForward(1001);
  const urls = await page.evaluate(
    () =>
      (
        window as unknown as {
          downloadUrls: { created: string[]; revoked: string[] };
        }
      ).downloadUrls
  );
  expect(urls.created.length).toBe(2);
  expect(urls.revoked).toEqual(urls.created);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Kept"
  );
});

test("a late source response after navigation cannot overwrite an accepted local draft", async ({
  page,
}) => {
  await sourceRoutes(page);
  let release: () => void = () => {
    throw new Error("Source request did not start");
  };
  let started: () => void = () => {};
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finished: () => void = () => {};
  const requestFinished = new Promise<void>((resolve) => {
    finished = resolve;
  });
  await page.route("**/trpc/**", async (route) => {
    if (!route.request().url().includes("listing.get")) return route.fallback();
    await new Promise<void>((resolve) => {
      release = resolve;
      started();
    });
    await route.fulfill({
      json: [
        {
          result: {
            data: {
              json: {
                label: "late",
                title: "Late source",
                items: [{ value: "Wrong" }],
              },
            },
          },
        },
      ],
    });
    finished();
  });
  await page.goto("/");
  // A client-side history navigation keeps the pending query in the same app.
  await expect(
    page.getByRole("button", { name: "Import list", exact: true })
  ).toBeVisible();
  await page.evaluate(() => {
    history.pushState(null, "", "/?list=late");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await requestStarted;
  await expect(
    page.getByRole("button", { name: "Import list", exact: true })
  ).toHaveCount(0);
  await page.goBack();
  await preview(page, "Accepted", ["Local"]);
  await applyButton(page).click();
  release();
  await requestFinished;
  expect((await exportList(page)).document).toEqual({
    format: "misorter-list",
    version: 1,
    title: "Accepted",
    items: [{ value: "Local" }],
  });
  await expect(page).toHaveURL(/http:\/\/127\.0\.0\.1:\d+\/$/);
});

async function pasteFromClipboard(page: Page, text: string) {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press("ControlOrMeta+V");
}

test("pasting into the import dialog previews a well-formed list at once", async ({
  page,
  context,
}) => {
  await sourceRoutes(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const dialog = page.getByRole("dialog");
  const apply = applyButton(page);

  // Malformed: errors, nothing to apply.
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  // Focus starts in the paste box, so a paste works straight away.
  await expect(page.getByLabel("Paste list")).toBeFocused();
  await pasteFromClipboard(page, '{"format":"misorter-list","version":1}');
  await expect(dialog.getByRole("alert")).toContainText("title");
  await expect(apply).toBeDisabled();

  // Well-formed: replaces the source, previews, and can be applied.
  await page.getByRole("button", { name: "Edit text" }).focus();
  await pasteFromClipboard(page, native("Pasted", ["Zulu", "Alpha"]));
  await expect(page.getByLabel("Paste list")).toHaveValue(
    native("Pasted", ["Zulu", "Alpha"])
  );
  await expect(page.getByLabel(/^Item 2/)).toHaveValue("Alpha");
  await expect(apply).toBeEnabled();
  // The text box folds away, and focus stays in the dialog.
  await expect(page.getByLabel("Paste list")).toBeHidden();
  await expect(page.getByRole("button", { name: "Edit text" })).toBeFocused();

  // Pasting into a field edits that field only.
  await page.getByLabel(/^Item 2/).fill("");
  await pasteFromClipboard(page, "Beta");
  await expect(page.getByLabel(/^Item 2/)).toHaveValue("Beta");
  await apply.click();
  await expect(page.getByLabel("Edit item 2", { exact: true })).toHaveValue(
    "Beta"
  );
});

test("pasting onto text already in the paste box adds to it", async ({
  page,
  context,
}) => {
  await sourceRoutes(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  const box = page.getByLabel("Paste list");
  await box.fill("Zulu\n");
  await pasteFromClipboard(page, "Alpha");
  await expect(box).toHaveValue("Zulu\nAlpha");
  await expect(box).toBeFocused();
  await expect(page.getByLabel(/^Item 2/)).toHaveValue("Alpha");

  // Replacing everything in the box previews, as an empty box does.
  await box.selectText();
  await pasteFromClipboard(page, "Kilo\nLima");
  await expect(page.getByLabel(/^Item 2/)).toHaveValue("Lima");
});

test("dropping a file reads it, and clearing returns to an empty paste box", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  const drop = async (target: string, name: string, text: string) => {
    const data = await page.evaluateHandle(
      ([name, text]) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([text], name, { type: "text/plain" }));
        return transfer;
      },
      [name, text]
    );
    await page
      .locator(target)
      .dispatchEvent("dragover", { dataTransfer: data });
    await page.locator(target).dispatchEvent("drop", { dataTransfer: data });
  };

  await drop(".import-panel", "Songs.txt", "Kilo\nLima");
  await expect(page.getByText("Songs.txt", { exact: true })).toBeVisible();
  await expect(listTitle(page)).toHaveValue("Songs");
  await expect(page.getByRole("textbox", { name: /^Item 2 / })).toHaveValue(
    "Lima"
  );

  // A drop beside the panel is still caught, never opened by the browser.
  const url = page.url();
  await drop(".import-position", "More.txt", "Mike");
  await expect(listTitle(page)).toHaveValue("More");
  expect(page.url()).toBe(url);

  await page.getByRole("button", { name: "Clear source" }).click();
  await expect(page.getByLabel("Paste list")).toBeFocused();
  await expect(page.getByLabel("Paste list")).toHaveValue("");
  await expect(listTitle(page)).toHaveCount(0);
  await expect(applyButton(page)).toBeDisabled();
});

test("a preview replaced by a newer source can't be edited or imported until it updates", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await preview(page, "Old", ["Old 1", "Old 2"]);
  const first = page.getByRole("textbox", { name: /^Item 1 / });
  await expect(first).toHaveValue("Old 1");
  await expect(applyButton(page)).toBeEnabled();

  // A new source waits for a typing pause; the old preview is now stale.
  await page
    .getByLabel("Paste list")
    .fill(native("New", ["New 1", "New 2", "New 3"]));
  await expect(first).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Remove item 1", exact: true })
  ).toBeDisabled();
  await expect(listTitle(page)).toBeDisabled();
  await expect(applyButton(page)).toBeDisabled();
  await expect(page.getByText("Updating the preview…")).toBeVisible();

  await expect(first).toHaveValue("New 1");
  await expect(first).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Import 3 items" })
  ).toBeEnabled();
});

test("the preview pager keeps focus and announces pages; removing a page's only row keeps focus", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await preview(
    page,
    "Pager",
    Array.from({ length: 51 }, (_, index) => `Item ${index + 1}`)
  );
  const pager = page
    .getByRole("dialog")
    .getByRole("navigation", { name: "Pages of items" });
  await expect(pager.getByRole("status")).toHaveText("1–50 of 51");
  const next = pager.getByRole("button", { name: "Next items" });
  await next.focus();
  await next.press("Enter");
  await expect(pager.getByRole("status")).toHaveText("51–51 of 51");
  await expect(next).toBeFocused();
  // The first row of the new page is brought into view.
  await expect(
    page.getByRole("textbox", { name: /^Item 51 / })
  ).toBeInViewport();

  await page
    .getByRole("button", { name: "Remove item 51", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Remove item 50", exact: true })
  ).toBeFocused();
  await expect(pager).toHaveCount(0);

  await page
    .getByRole("button", { name: "Remove item 50", exact: true })
    .press("Enter");
  // The row after it is gone too, so focus moves to the one before.
  await expect(
    page.getByRole("button", { name: "Remove item 49", exact: true })
  ).toBeFocused();
});

test("a stale preview keeps readable text in both themes", async ({ page }) => {
  await sourceRoutes(page);
  await page.goto("/");
  await preview(page, "Old", ["Old 1", "Old 2"]);
  const first = page.getByRole("textbox", { name: /^Item 1 / });
  await expect(first).toHaveValue("Old 1");
  // A source that can't be read leaves the last preview up, disabled.
  await page.getByLabel("Paste list").fill("{ not json");
  await expect(
    page.getByText("Showing the last list that could be read.", {
      exact: false,
    })
  ).toBeVisible();
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (value) => document.documentElement.setAttribute("data-theme", value),
      theme
    );
    const { opacity, color, secondary } = await first.evaluate((element) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--color-text-secondary)";
      element.closest("section")!.append(probe);
      const secondary = getComputedStyle(probe).color;
      probe.remove();
      let opacity = 1;
      for (let node: Element | null = element; node; node = node.parentElement)
        opacity *= Number(getComputedStyle(node).opacity);
      return { opacity, color: getComputedStyle(element).color, secondary };
    });
    expect(opacity).toBe(1);
    expect(color).toBe(secondary);
  }
});

test("CSV notes are announced from a status region around the list", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("List file").setInputFiles({
    name: "songs.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("value,notes\nAlpha,one\nBravo,two\n"),
  });
  const notes = page.locator(".import-notices");
  await expect(notes).toContainText("Unused columns");
  await expect(notes).not.toHaveAttribute("role", "status");
  await expect(notes.locator("xpath=..")).toHaveAttribute("role", "status");
});

test("on a phone, text being edited leaves room for a labelled preview", async ({
  page,
}) => {
  await sourceRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  const source = page.getByLabel("Paste list");
  await source.fill(
    Array.from({ length: 30 }, (_, index) => `Coffee ${index + 1}`).join("\n")
  );
  const heading = page.getByRole("heading", { name: "Preview", exact: true });
  await expect(heading).toBeVisible();
  await expect(page.getByRole("region", { name: "Preview" })).toBeVisible();
  expect(
    await source.evaluate((element) => element.getBoundingClientRect().height)
  ).toBeLessThanOrEqual(121);
  await page.getByRole("button", { name: "Go to preview" }).click();
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(
    page.getByRole("textbox", { name: /^Item 1 / })
  ).toBeInViewport();
});
