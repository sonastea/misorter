import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { mockTrpc } from "./mock-trpc";

type Entry = { file: string; imports?: string[]; css?: string[] };
const manifest: Record<string, Entry> = JSON.parse(
  readFileSync("dist/.vite/manifest.json", "utf8")
);
const modules: Record<string, string[]> = JSON.parse(
  readFileSync("dist/module-inventory.json", "utf8")
);
const fileFor = (name: string) => {
  const file = Object.keys(modules).find((file) =>
    modules[file].some((id) => id.endsWith(name))
  );
  if (!file) throw new Error(`Missing module: ${name}`);
  return file;
};
const feature = {
  import: fileFor("/src/components/ListImportDialog.tsx"),
  export: fileFor("/src/components/ListExportDialog.tsx"),
  sort: fileFor("/src/components/Sort.tsx"),
  tour: fileFor("/src/components/QuickTour.tsx"),
  poll: fileFor("/src/components/CreatePollButton.tsx"),
};
const draft = {
  label: "source",
  title: "Original",
  items: [{ value: "Zulu" }, { value: "Alpha" }],
};
async function api(page: Page) {
  await mockTrpc(page, { "listing.get": draft });
}
function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("homepage and font are discovered without executing entry JavaScript", async ({
  page,
}) => {
  const home = fileFor("/src/routes/index.tsx?tsr-split=component");
  const requests: string[] = [];
  page.on("request", (request) =>
    requests.push(new URL(request.url()).pathname.slice(1))
  );
  await page.route(`**/${manifest["index.html"].file}`, (route) =>
    route.abort()
  );
  await page.goto("/?list=shared");
  await expect.poll(() => requests).toContain(home);
  await expect.poll(() => requests).toContain("fonts/Merriweather-Sans.woff2");
  await expect(page.locator("#root")).toBeEmpty();
  for (const file of Object.values(feature))
    expect(requests).not.toContain(file);

  requests.length = 0;
  await page.goto("/admin/dashboard");
  expect(requests).not.toContain(home);
  await expect(
    page.locator(`link[rel="modulepreload"][href="/${home}"]`)
  ).toHaveCount(0);
});

for (const { stored, system, expected } of [
  { stored: "dark", system: "light", expected: "dark" },
  { stored: "light", system: "dark", expected: "light" },
  { stored: null, system: "dark", expected: "dark" },
  { stored: "invalid", system: "light", expected: "light" },
] as const) {
  test(`theme before React: saved ${stored}, system ${system}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: system });
    await page.addInitScript((value) => {
      if (value === null) localStorage.removeItem("theme");
      else localStorage.setItem("theme", value);
    }, stored);
    await page.route(`**/${manifest["index.html"].file}`, (route) =>
      route.abort()
    );
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", expected);
    await expect(page.locator("#root")).toBeEmpty();
    await page.unroute(`**/${manifest["index.html"].file}`);
    await api(page);
    await page.reload();
    await expect(
      page.getByRole("switch", { name: "Dark mode" })
    ).toHaveAttribute("aria-checked", String(expected === "dark"));
    await expect(page.locator("html")).toHaveAttribute("data-theme", expected);
  });
}

test("theme bootstrap and toggle tolerate unavailable storage", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await api(page);
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("switch", { name: "Dark mode", checked: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

function staticAssets(...roots: string[]) {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const entry = Object.values(manifest).find((entry) => entry.file === file);
    entry?.css?.forEach((css) => seen.add(css));
    entry?.imports?.forEach((key) => visit(manifest[key].file));
  };
  roots.forEach(visit);
  return seen;
}

test("the CSV worker shares the dialog's reader without loading the UI", async ({
  page,
}) => {
  const worker = fileFor("/src/utils/list-transfer/parse.worker.ts");
  const dependencies = staticAssets(worker);
  const reader = [...dependencies].find((file) =>
    modules[file]?.some((id) => id.includes("/node_modules/csv-parse/"))
  );
  expect(reader).toBeDefined();
  for (const file of dependencies)
    expect(
      modules[file]?.some((id) => /\/(?:react|react-dom)\//.test(id))
    ).toBe(false);

  await api(page);
  await page.goto("/");
  const warmed = page.waitForResponse(`**/${reader}`);
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  expect((await warmed).ok()).toBe(true);
});

test("cold public graph and requests exclude optional JS and admin CSS", async ({
  page,
}) => {
  const seen = staticAssets(
    manifest["index.html"].file,
    fileFor("/src/routes/index.tsx?tsr-split=component")
  );
  for (const file of Object.values(feature)) expect(seen.has(file)).toBe(false);
  // Retry cache-busts only the entry: its static dependencies must already be in
  // the successfully loaded homepage graph, never another failed optional module.
  for (const file of Object.values(feature)) {
    const entry = Object.values(manifest).find((entry) => entry.file === file)!;
    for (const key of entry.imports ?? [])
      expect(seen.has(manifest[key].file)).toBe(true);
  }
  for (const file of seen) {
    expect(
      modules[file]?.filter((id) => id.includes("/@floating-ui/")) ?? []
    ).toEqual([]);
    expect(modules[file]?.some((id) => id.includes("csv-parse")) ?? false).toBe(
      false
    );
    if (file.endsWith(".css"))
      expect(readFileSync(`dist/${file}`, "utf8")).not.toMatch(
        /adminAuth-|adminDashboard-|tour-spot/
      );
  }
  const requested: string[] = [];
  page.on("request", (request) =>
    requested.push(new URL(request.url()).pathname.slice(1))
  );
  await api(page);
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Import list", exact: true })
  ).toBeVisible();
  for (const file of Object.values(feature))
    expect(requested).not.toContain(file);
  const adminCss = Object.values(manifest)
    .flatMap((entry) => entry.css ?? [])
    .filter((file) =>
      readFileSync(`dist/${file}`, "utf8").includes("adminAuth-")
    );
  expect(new Set(adminCss).size).toBe(1);
  for (const file of adminCss) expect(requested).not.toContain(file);
  await page.goto("/admin/dashboard");
  await expect(
    page.getByRole("heading", { name: "Sign in required" })
  ).toBeVisible();
  for (const file of adminCss) expect(requested).toContain(file);
});

test("slow export captures the click snapshot and canceled import never opens", async ({
  page,
}) => {
  await api(page);
  const exportGate = latch();
  await page.route(`**/${feature.export}`, async (route) => {
    await exportGate.promise;
    await route.continue();
  });
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  const trigger = page.getByRole("button", {
    name: "Export list",
    exact: true,
  });
  await trigger.click();
  await expect(page.getByRole("status")).toContainText("Loading export");
  await expect(trigger).toBeFocused();
  await page.getByLabel("Edit item 1", { exact: true }).fill("Later edit");
  exportGate.release();
  await expect(page.getByRole("dialog")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON" }).click();
  const path = await (await download).path();
  expect(JSON.parse(readFileSync(path!, "utf8")).items[0].value).toBe("Zulu");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const importGate = latch();
  await page.route(`**/${feature.import}`, async (route) => {
    await importGate.promise;
    await route.continue();
  });
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByRole("button", { name: "Cancel import" }).click();
  const loaded = page.waitForResponse((response) =>
    response.url().endsWith(feature.import)
  );
  importGate.release();
  await loaded;
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Later edit"
  );
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await expect(page.getByLabel("Paste list")).toBeVisible();
});

test("tour retries after a failed first load and reopens offline", async ({
  page,
  context,
}) => {
  await api(page);
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Quick tour", exact: true });
  await expect(trigger).toBeVisible();
  await context.setOffline(true);
  await trigger.click();
  await expect(page.getByRole("alert")).toContainText("Could not load tour");
  await context.setOffline(false);
  await page.getByRole("button", { name: "Retry tour" }).click();
  const next = page.getByRole("button", { name: "Next", exact: true });
  await expect(next).toBeFocused();
  await expect(page.locator(".tour-spot")).toHaveCSS("position", "absolute");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await context.setOffline(true);
  await trigger.click();
  await expect(next).toBeFocused();
});

test("unavailable first use preserves the draft, retries online, then works offline", async ({
  page,
  context,
}) => {
  await api(page);
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await context.setOffline(true);
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not load import");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await expect(page).toHaveURL(/list=source/);
  await context.setOffline(false);
  await page.getByRole("button", { name: "Retry import" }).click();
  await expect(page.getByLabel("Paste list")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Import list", exact: true })
  ).toBeFocused();
  await context.setOffline(true);
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByLabel("Paste list").fill("One\nTwo");
  await expect(
    page.getByRole("button", { name: "Import 2 items", exact: true })
  ).toBeEnabled();
});

test("Start cancellation has no persistence and delayed Start revalidates current edits", async ({
  page,
}) => {
  await api(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") writes.push(request.url());
  });
  const gate = latch();
  await page.route(`**/${feature.sort}`, async (route) => {
    await gate.promise;
    await route.continue();
  });
  await page.goto("/");
  for (const value of ["Alpha", "Zulu"]) {
    await page
      .getByLabel("Add an item to the list", { exact: true })
      .fill(value);
    await page
      .getByRole("button", { name: "Add item to the list", exact: true })
      .click();
  }
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByRole("button", { name: "Cancel sorting" }).click();
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Edit item 1", { exact: true }).fill(" ");
  gate.release();
  await expect(page.getByRole("alert")).toContainText("nonblank");
  expect(writes).toEqual([]);
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    " "
  );
});

test("signed-out dashboard offers a sign-in link back to itself", async ({
  page,
}) => {
  await api(page);
  await page.goto("/admin/dashboard");
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/admin/dashboard"
  );
});

test("failed sorting and export chunks retry without losing the running session", async ({
  page,
}) => {
  await api(page);
  await page.route("https://id.twitch.tv/**", (route) =>
    route.fulfill({ status: 401, json: { status: 401 } })
  );
  let exportAttempts = 0;
  // Vite modulepreloads a feature chunk alongside its stylesheet, so the
  // first attempt can request the chunk twice; fail all of them.
  let sortOffline = true;
  const sortRequests: string[] = [];
  await page.route(`**/${feature.sort}*`, (route) => {
    sortRequests.push(route.request().url());
    return sortOffline ? route.abort("failed") : route.continue();
  });
  await page.route(`**/${feature.export}*`, (route) =>
    ++exportAttempts === 1 ? route.abort("failed") : route.continue()
  );
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not load sorting");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  sortOffline = false;
  const firstAttempt = sortRequests.length;
  await page.getByRole("button", { name: "Retry sorting" }).click();
  const progress = await page.locator(".sort-gridHeader").innerText();
  await page
    .getByRole("button", { name: "Export input list", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Could not load export");
  await page.getByRole("button", { name: "Retry export" }).click();
  await expect(
    page.getByRole("button", { name: "Download JSON" })
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sort-gridHeader")).toHaveText(progress, {
    useInnerText: true,
  });
  expect(sortRequests.slice(firstAttempt)).toEqual([
    expect.stringContaining("?retry=1"),
  ]);
  expect(exportAttempts).toBe(2);
});

test("a feature stylesheet that failed to load is fetched again before the feature mounts", async ({
  page,
}) => {
  await api(page);
  await page.route("https://id.twitch.tv/**", (route) =>
    route.fulfill({ status: 401, json: { status: 401 } })
  );
  const [sortCss] = manifest["src/components/Sort.tsx"].css ?? [];
  expect(sortCss).toMatch(/\.css$/);
  // Sorting styles are not part of the homepage.
  expect(manifest["index.html"].css ?? []).not.toContain(sortCss);
  const cssRequests: string[] = [];
  await page.route(`**/${sortCss}*`, (route) => {
    cssRequests.push(route.request().url());
    return cssRequests.length === 1 ? route.abort("failed") : route.continue();
  });
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not load sorting");
  await page.getByRole("button", { name: "Retry sorting" }).click();
  const container = page.locator(".sort-container");
  await expect(container).toBeVisible();
  expect(
    await container.evaluate((element) => getComputedStyle(element).display)
  ).toBe("grid");
  expect(cssRequests).toHaveLength(2);
  expect(cssRequests[1]).toContain("?retry=1");
});

async function startSort(page: Page, values: string[]) {
  for (const value of values) {
    await page
      .getByLabel("Add an item to the list", { exact: true })
      .fill(value);
    await page
      .getByRole("button", { name: "Add item to the list", exact: true })
      .click();
  }
  await page.getByRole("button", { name: "Start", exact: true }).click();
}

test("anonymous Start never requests the Twitch poll chunk", async ({
  page,
}) => {
  await api(page);
  const requested: string[] = [];
  page.on("request", (request) =>
    requested.push(new URL(request.url()).pathname.slice(1))
  );
  await page.goto("/");
  await startSort(page, ["Alpha", "Bravo", "Charlie"]);
  await expect(
    page.getByRole("button", {
      name: "Sign in through twitch to create polls",
    })
  ).toBeVisible();
  await page.locator(".sort-leftField").click();
  await expect(page.locator(".sort-gridHeader")).toContainText("Battle #2");
  expect(requested).toContain(feature.sort);
  expect(requested).not.toContain(feature.poll);
});

test("a failed Twitch poll chunk retries in the toolbar while battles continue", async ({
  page,
  context,
}) => {
  await api(page);
  await page.route("https://id.twitch.tv/oauth2/validate", (route) =>
    route.fulfill({ json: { user_id: "broadcaster" } })
  );
  const pollRequests: string[] = [];
  await page.route(`**/${feature.poll}*`, (route) => {
    pollRequests.push(route.request().url());
    return pollRequests.length === 1 ? route.abort("failed") : route.continue();
  });
  await page.goto("/");
  await context.addCookies([
    {
      name: "Authorization",
      value: "Bearer test-token",
      url: new URL("/", page.url()).href,
    },
  ]);
  await startSort(page, ["Alpha", "Bravo", "Charlie"]);
  const retry = page.getByRole("button", {
    name: "Retry loading Twitch poll",
  });
  await expect(retry).toBeVisible();
  const header = page.locator(".sort-gridHeader");
  await expect(header).toContainText("Battle #1");
  await page.locator(".sort-leftField").click();
  await expect(header).toContainText("Battle #2");
  const option1 = await page.locator("#leftField").innerText();
  const option2 = await page.locator("#rightField").innerText();
  // Battle #2 replaced the right-hand option, so a stale default would show.
  expect(option2).not.toBe("Bravo");
  const status = page.getByRole("status").filter({ hasText: "Twitch poll" });
  await expect(status).toHaveText("Couldn’t load the Twitch poll.");
  const retried = page.waitForResponse(
    (response) =>
      response.url().includes(`${feature.poll}?retry=1`) && response.ok()
  );
  await retry.click();
  await retried;
  const poll = page.getByRole("button", { name: "Create a twitch poll" });
  await expect(poll).toBeFocused();
  await poll.click();
  await expect(page.locator(".sort-pollPanel")).toBeVisible();
  await expect(page.getByLabel("Option 1", { exact: true })).toHaveValue(
    option1
  );
  await expect(page.getByLabel("Option 2", { exact: true })).toHaveValue(
    option2
  );
  await expect(header).toContainText("Battle #2");
  expect(pollRequests).toHaveLength(2);
});

test("a poll retry that finishes after focus moves on does not steal focus", async ({
  page,
  context,
}) => {
  await api(page);
  await page.route("https://id.twitch.tv/oauth2/validate", (route) =>
    route.fulfill({ json: { user_id: "broadcaster" } })
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let requests = 0;
  await page.route(`**/${feature.poll}*`, async (route) => {
    requests++;
    if (requests === 1) return route.abort("failed");
    await held;
    return route.continue();
  });
  await page.goto("/");
  await context.addCookies([
    {
      name: "Authorization",
      value: "Bearer test-token",
      url: new URL("/", page.url()).href,
    },
  ]);
  await startSort(page, ["Alpha", "Bravo", "Charlie"]);
  const retry = page.getByRole("button", {
    name: "Retry loading Twitch poll",
  });
  await retry.click();
  await expect(
    page.getByRole("status").filter({ hasText: "Twitch poll" })
  ).toHaveText("Loading the Twitch poll");
  // The user keeps ranking while the chunk downloads.
  const left = page.locator(".sort-leftField");
  await left.focus();
  release();
  const poll = page.getByRole("button", { name: "Create a twitch poll" });
  await expect(poll).toBeVisible();
  await expect(left).toBeFocused();
  await expect(poll).not.toBeFocused();
});

test("a departed setup ignores its load and returning starts a fresh session without another visit", async ({
  page,
}) => {
  await api(page);
  await page.route("https://id.twitch.tv/**", (route) =>
    route.fulfill({ status: 401, json: { status: 401 } })
  );
  const gate = latch();
  let sortDownloads = 0;
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith(feature.sort)) sortDownloads++;
    if (request.method() === "POST") writes.push(request.url());
  });
  await page.route(`**/${feature.import}`, async (route) => {
    await gate.promise;
    await route.continue();
  });
  await page.goto("/?list=source");
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  await expect.poll(() => writes.length).toBe(1);
  await page.getByRole("button", { name: "Import list", exact: true }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Export input list", exact: true })
  ).toBeVisible();
  const loaded = page.waitForResponse((response) =>
    response.url().endsWith(feature.import)
  );
  gate.release();
  await loaded;
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByText("Alpha", { exact: true }).click();
  await expect(
    page.getByRole("table", { name: "Ranking results" })
  ).toBeVisible();
  await page.getByRole("button", { name: "← Back", exact: true }).click();
  await page.getByRole("button", { name: "Back to list", exact: true }).click();
  await expect(page.getByLabel("Edit item 1", { exact: true })).toHaveValue(
    "Zulu"
  );
  // The finished ranking is saved on this device; Start over begins anew.
  await page.getByRole("button", { name: "Start over", exact: true }).click();
  await expect(page.getByText("Alpha", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Ranking results" })
  ).toHaveCount(0);
  expect(sortDownloads).toBe(1);
  expect(writes).toHaveLength(1);
});
