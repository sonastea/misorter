import { expect, test } from "bun:test";
import { withContentKeys } from "../../src/utils/react-keys";

const keysOf = (values: string[]) =>
  withContentKeys(values, (value) => value).map(({ key }) => key);

test("keys are unique when content repeats", () => {
  const keys = keysOf(["a", "b", "a", "a"]);
  expect(new Set(keys).size).toBe(keys.length);
});

test("content that mimics a suffixed key does not collide", () => {
  const keys = keysOf(["a", "a", '["a",1]', "a#1"]);
  expect(new Set(keys).size).toBe(keys.length);
});

test("keys follow content when the list is reordered", () => {
  const before = withContentKeys(["x", "y", "x"], (value) => value);
  const after = withContentKeys(["y", "x", "x"], (value) => value);
  const keyOf = (list: typeof before, value: string) =>
    list.find(({ item }) => item === value)?.key;
  expect(keyOf(after, "y")).toBe(keyOf(before, "y"));
  expect(keyOf(after, "x")).toBe(keyOf(before, "x"));
});

test("items are returned in order", () => {
  const items = [{ value: "a" }, { value: "b" }];
  expect(
    withContentKeys(items, (item) => item.value).map(({ item }) => item)
  ).toEqual(items);
});
