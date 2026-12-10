/**
 * Renders a ranking to PNG from its rows, not from the on-screen table
 * (which shows one page). Each image is one bounded, readable page, built
 * off-screen with the results table's own classes, so fonts, wrapping, ties
 * and the current theme match what's on screen. The page has a fixed width,
 * so a phone and a desktop export the same images.
 *
 * Loaded only when someone heads for the download button, as one chunk
 * with its dependencies, so retrying its URL after a failed load (offline)
 * is enough to recover.
 */
import { getFontEmbedCSS, toBlob } from "html-to-image";
import type { ResultRow } from "@/utils/sort-engine";
import { zipStore } from "@/utils/zip";

/** At most this many rows per image. */
export const PNG_PAGE_ROWS = 100;
/** CSS pixels, title and footer included; under 8,000 px at a ratio of 2. */
export const MAX_PAGE_HEIGHT = 4000;
const PIXEL_RATIO = 2;

/**
 * A piece of one row on a page: all of its text, or, for an item too tall
 * for one page, the part from `from` to `to`.
 */
type Segment = { index: number; from: number; to: number };

function cell(text: string, className: string, tag: "td" | "th" | "p" = "td") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function marker(text: string) {
  const span = document.createElement("span");
  span.className = "sort-exportContinued";
  span.textContent = text;
  return span;
}

function fillRow(
  row: HTMLTableRowElement,
  rows: readonly ResultRow[],
  { index, from, to }: Segment
) {
  const { rank, value } = rows[index];
  const text = cell(value.slice(from, to), "sort-rightItemRow");
  if (from > 0) text.prepend(marker("(continued) "));
  if (to < value.length) text.append(marker(" (continues on the next page)"));
  row.replaceChildren(cell(String(rank), "sort-leftItemRow"), text);
}

function buildPage(
  title: string,
  rows: readonly ResultRow[],
  segments: readonly Segment[],
  info: string | null
) {
  const page = document.createElement("div");
  page.className = "sort-exportPage";
  page.append(cell(title, "sort-exportTitle", "p"));
  const table = document.createElement("table");
  table.className = "sort-resultsTable";
  const head = table.createTHead();
  head.className = "sort-resultsHeaderContainer";
  head
    .insertRow()
    .append(
      cell("rank", "sort-resultsHeader", "th"),
      cell("options", "sort-resultsHeader", "th")
    );
  const body = table.createTBody();
  for (const segment of segments) {
    const row = body.insertRow();
    row.className = "sort-itemRow";
    fillRow(row, rows, segment);
  }
  page.append(table);
  if (info !== null) page.append(cell(info, "sort-exportPageInfo", "p"));
  return { page, body };
}

/** Never cut between the two halves of a surrogate pair. */
function safeEnd(text: string, end: number) {
  const code = text.charCodeAt(end - 1);
  return code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

/** Room reserved for the longest footer a page can have. */
const FOOTER_SAMPLE =
  "Page 9,999 of 9,999 · Ranks 9,999–9,999 · items 9,999–9,999 of 9,999";

/**
 * Lays out every page before any is drawn, so each image can say how many
 * there are. Rows that fit are kept whole; an item taller than a page on
 * its own continues on the next.
 */
function planPages(
  stage: HTMLElement,
  title: string,
  rows: readonly ResultRow[]
): Segment[][] {
  const plans: Segment[][] = [];
  let cursor = { index: 0, from: 0 };
  while (cursor.index < rows.length) {
    const segments: Segment[] = [];
    for (
      let index = cursor.index;
      index < Math.min(rows.length, cursor.index + PNG_PAGE_ROWS);
      index++
    ) {
      const from = index === cursor.index ? cursor.from : 0;
      segments.push({ index, from, to: rows[index].value.length });
    }
    const { page, body } = buildPage(title, rows, segments, FOOTER_SAMPLE);
    stage.replaceChildren(page);
    const pageBox = page.getBoundingClientRect();
    const tableBottom = body.getBoundingClientRect().bottom;
    // Everything below the rows (footer, padding) must fit too.
    const limit =
      pageBox.top + MAX_PAGE_HEIGHT - (pageBox.bottom - tableBottom);
    let count = segments.length;
    while (
      count > 0 &&
      body.rows[count - 1].getBoundingClientRect().bottom > limit
    ) {
      count--;
    }
    if (count > 0) {
      plans.push(segments.slice(0, count));
      const last = segments[count - 1];
      cursor = { index: last.index + 1, from: 0 };
      continue;
    }

    // The first row alone is too tall: keep as much of it as fits.
    while (body.rows.length > 1) body.deleteRow(-1);
    const first = segments[0];
    const value = rows[first.index].value;
    const fits = (to: number) => {
      fillRow(body.rows[0], rows, { ...first, to });
      return body.rows[0].getBoundingClientRect().bottom <= limit;
    };
    let low = first.from + 1;
    let high = Math.max(low, value.length - 1);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(middle)) low = middle;
      else high = middle - 1;
    }
    let to = low;
    // Prefer ending at a line break or a space in the later half.
    const breakAt = Math.max(
      value.lastIndexOf("\n", to - 1),
      value.lastIndexOf(" ", to - 1)
    );
    if (breakAt + 1 > first.from + (to - first.from) / 2) to = breakAt + 1;
    to = Math.max(first.from + 1, safeEnd(value, to));
    plans.push([{ ...first, to }]);
    cursor = { index: first.index, from: to };
  }
  return plans;
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export type PngPage = { blob: Blob; first: number; last: number };

/**
 * Renders `rows` as one or more PNG pages. Yields to the browser between
 * pages; `onProgress` reports pages drawn so far.
 */
export async function renderResultPages(
  rows: readonly ResultRow[],
  title: string,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<PngPage[]> {
  const stage = document.createElement("div");
  stage.className = "sort-exportStage";
  stage.setAttribute("aria-hidden", "true");
  document.body.append(stage);
  const pages: PngPage[] = [];
  let fontEmbedCSS: string | undefined;
  try {
    const plans = planPages(stage, title, rows);
    for (const [number, segments] of plans.entries()) {
      signal?.throwIfAborted();
      const first = segments[0].index;
      const last = segments[segments.length - 1].index;
      const info =
        plans.length > 1
          ? `Page ${(number + 1).toLocaleString()} of ${plans.length.toLocaleString()} · Ranks ${rows[first].rank}–${rows[last].rank} · items ${(first + 1).toLocaleString()}–${(last + 1).toLocaleString()} of ${rows.length.toLocaleString()}`
          : null;
      const { page } = buildPage(title, rows, segments, info);
      stage.replaceChildren(page);
      // Fonts are the same for every page: embed them once.
      fontEmbedCSS ??= await getFontEmbedCSS(page);
      const blob = await toBlob(page, {
        pixelRatio: PIXEL_RATIO,
        cacheBust: true,
        fontEmbedCSS,
      });
      if (!blob) throw new Error("The browser could not draw the image.");
      pages.push({ blob, first: first + 1, last: last + 1 });
      onProgress(number + 1, plans.length);
      await nextTask();
    }
  } finally {
    stage.remove();
  }
  return pages;
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Revoke once the browser has taken the download.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

const baseName = () =>
  `misorter-results-${new Date().toLocaleString("default", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })}`;

/**
 * Downloads the ranking as one PNG, or, when it needs more than one
 * readable page, as a ZIP of numbered PNG pages. Resolves to the number of
 * pages saved; an aborted export downloads nothing.
 */
export async function downloadResultsPng(
  rows: readonly ResultRow[],
  title: string,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal
) {
  const pages = await renderResultPages(rows, title, onProgress, signal);
  signal?.throwIfAborted();
  const name = baseName();
  if (pages.length === 1) {
    download(pages[0].blob, `${name}.png`);
  } else {
    const digits = String(pages.length).length;
    const entries = await Promise.all(
      pages.map(async ({ blob }, index) => ({
        name: `misorter-results-page-${String(index + 1).padStart(digits, "0")}.png`,
        data: new Uint8Array(await blob.arrayBuffer()),
      }))
    );
    signal?.throwIfAborted();
    download(zipStore(entries), `${name}.zip`);
  }
  return pages.length;
}
