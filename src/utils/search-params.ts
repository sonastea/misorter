import {
  defaultParseSearch,
  defaultStringifySearch,
} from "@tanstack/react-router";
import { listParam } from "@/utils/list-param";

/** The router's `parseSearch`: the default, except that `list` stays raw. */
export const parseSearch = (searchStr: string): Record<string, unknown> => {
  const search: Record<string, unknown> = defaultParseSearch(searchStr);
  const list = listParam(new URLSearchParams(searchStr).getAll("list"));
  if (list !== undefined) search.list = list;
  return search;
};

/**
 * The router's `stringifySearch`: the default, except that a string `list`
 * is written as is (the default quotes values that look like JSON).
 */
export const stringifySearch = (search: Record<string, unknown>) => {
  const { list } = search;
  if (typeof list !== "string") return defaultStringifySearch(search);
  // Encode every other key the default way, keeping the key order.
  const params = new URLSearchParams(
    defaultStringifySearch({ ...search, list: "" })
  );
  params.set("list", list);
  const query = params.toString();
  return query ? `?${query}` : "";
};
