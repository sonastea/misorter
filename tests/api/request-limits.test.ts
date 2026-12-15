import { expect, mock, test } from "bun:test";
import worker from "../../src/server/server";
import { MAX_BATCH_SIZE } from "../../src/utils/trpc-limits";

const draft = { title: "Test", items: [{ value: "A" }, { value: "B" }] };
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
