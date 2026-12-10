import { expect, test } from "bun:test";
import { listParam } from "../../src/utils/list-param";
import { parseSearch, stringifySearch } from "../../src/utils/search-params";

// Valid labels (16 characters from the label alphabet) that the default
// search parsing would read as something else.
const DIGITS = "1234567890123456"; // a number below 2^53
const BIG_DIGITS = "9999999999999999"; // a number above 2^53 (loses digits)
const EXPONENT = "1e99999999999999"; // valid JSON: Infinity
const ORDINARY = "Ab1x000000000000";

test("share labels are read exactly as written", () => {
  for (const label of [DIGITS, BIG_DIGITS, EXPONENT, ORDINARY, "true"]) {
    expect(parseSearch(`?list=${label}`)).toEqual({ list: label });
  }
});

test("links quoted by the default serializer still name the same list", () => {
  expect(parseSearch(`?list=${encodeURIComponent(`"${DIGITS}"`)}`)).toEqual({
    list: DIGITS,
  });
});

test("the app writes labels unquoted, and reads back what it wrote", () => {
  for (const label of [DIGITS, BIG_DIGITS, EXPONENT, ORDINARY]) {
    const query = stringifySearch({ list: label, code: "c" });
    expect(query).toBe(`?list=${label}&code=c`);
    expect(parseSearch(query)).toEqual({ list: label, code: "c" });
  }
  // Key order is kept and other keys are encoded the default way.
  expect(stringifySearch({ code: "123", list: DIGITS })).toBe(
    `?code=%22123%22&list=${DIGITS}`
  );
  expect(stringifySearch({})).toBe("");
});

test("other keys and repeated or empty labels parse the default way", () => {
  expect(parseSearch("?code=123&list=a&list=b")).toEqual({
    code: 123,
    list: ["a", "b"],
  });
  expect(parseSearch("?list=")).toEqual({ list: "" });
  expect(listParam([])).toBeUndefined();
  expect(listParam([""])).toBeUndefined();
  expect(listParam(['"'])).toBe('"');
  expect(listParam(['"not json'])).toBe('"not json');
});

test("listParam is self-contained, so the build can inline its source", () => {
  const inlined = new Function(`return (${listParam.toString()})`)() as (
    values: string[]
  ) => string | undefined;
  for (const values of [[DIGITS], [`"${DIGITS}"`], ["a", "b"], [""], ["x"]]) {
    expect(inlined(values)).toEqual(listParam(values));
  }
});
