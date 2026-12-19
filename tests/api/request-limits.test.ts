import { expect, mock, spyOn, test } from "bun:test";
import worker from "../../src/server/server";
import { MAX_BATCH_SIZE } from "../../src/utils/trpc-limits";

const draft = { title: "Test", items: [{ value: "A" }, { value: "B" }] };

test("admin posts require JSON and reject foreign browser requests before auth", async () => {
  for (const headers of [
    { "content-type": "multipart/form-data; boundary=test" },
    { "content-type": "application/json", "sec-fetch-site": "same-site" },
    { "content-type": "application/json", origin: "https://other.test" },
    { "content-type": "application/json", "sec-fetch-site": "cross-site" },
  ] as HeadersInit[]) {
    const response = await worker.fetch(
      new Request("https://example.com/admin/trpc/notice.delete", {
        method: "POST",
        headers,
      }),
      {},
      { waitUntil: () => {} }
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
});

test("same-origin JSON reaches admin auth and responses are not cached", async () => {
  const response = await worker.fetch(
    new Request("https://example.com/admin/trpc/notice.delete", {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        "sec-fetch-site": "same-origin",
      },
      body: "{}",
    }),
    {},
    { waitUntil: () => {} }
  );
  expect(response.status).toBe(401);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
});

test.each([
  ["private details", "api.error"],
  ["D1_ERROR: private details", "api.storage_error"],
])("internal errors export sanitized events for %s", async (message, event) => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const oldConfig = process.env.SIGNOZ_LOGS_ENDPOINT;
  process.env.SIGNOZ_LOGS_ENDPOINT = JSON.stringify({
    url: "https://collector.test/v1/logs",
    token: "secret",
  });
  const sent: string[] = [];
  const tasks: Promise<unknown>[] = [];
  const send = spyOn(globalThis, "fetch").mockImplementation((async (
    _url,
    init
  ) => {
    sent.push(String(init?.body));
    return Response.json({});
  }) as typeof fetch);
  try {
    const response = await worker.fetch(
      new Request("https://example.com/trpc/listing.create", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-ray": "test-ray" },
        body: JSON.stringify({ json: { ...draft, title: "private title" } }),
      }),
      {
        LIST_CREATE_LIMIT: {
          limit: async () => {
            throw new Error(message);
          },
        },
      },
      { waitUntil: (task) => tasks.push(task) }
    );
    await Promise.all(tasks);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(event);
    expect(sent[0]).toContain("listing.create");
    expect(sent[0]).toContain("test-ray");
    expect(sent[0]).not.toMatch(/private|secret/);
    expect(response.status).toBe(500);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "listing.create",
        status: 500,
        cfRay: "test-ray",
      })
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  } finally {
    log.mockRestore();
    send.mockRestore();
    if (oldConfig === undefined) delete process.env.SIGNOZ_LOGS_ENDPOINT;
    else process.env.SIGNOZ_LOGS_ENDPOINT = oldConfig;
  }
});
const post = (path: string, body: BodyInit) => {
  const limit = mock(async () => ({ success: false }));
  const response = worker.fetch(
    new Request(`https://example.com/trpc/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }),
    { LIST_CREATE_LIMIT: { limit } },
    { waitUntil: () => {} }
  );
  return { response, limit };
};

test("a near-1 MiB draft and a second creation are charged separately", async () => {
  const large = {
    title: "Large",
    items: Array.from({ length: 1000 }, () => ({ value: "x".repeat(1000) })),
  };
  const { response, limit } = post(
    "listing.create,listing.create?batch=1",
    JSON.stringify({ 0: { json: large }, 1: { json: draft } })
  );
  expect((await response).status).toBe(429);
  expect(limit).toHaveBeenCalledTimes(2);
});

test("an oversized batch is rejected before any mutation runs", async () => {
  const calls = Array(MAX_BATCH_SIZE + 1).fill("listing.create");
  const { response, limit } = post(
    `${calls.join(",")}?batch=1`,
    JSON.stringify({ 0: { json: draft } })
  );
  expect((await response).status).toBe(400);
  expect(limit).not.toHaveBeenCalled();
});

test("the body limit applies across chunks without Content-Length", async () => {
  const { response, limit } = post(
    "listing.create",
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(" ".repeat(1024 * 1024)));
        controller.enqueue(encoder.encode(" ".repeat(1024 * 1024)));
        controller.enqueue(encoder.encode(JSON.stringify({ json: draft })));
        controller.close();
      },
    })
  );
  expect((await response).status).toBe(413);
  expect(limit).not.toHaveBeenCalled();
});
