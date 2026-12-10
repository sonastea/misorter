/**
 * Renders a ranking to PNG from its rows, not from the on-screen table
 * (which shows one page). Each image is one bounded, readable page, built
 * off-screen with the results table's own classes, so fonts, wrapping, ties
 * and the current theme match what's on screen.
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
/** CSS pixels; at a pixel ratio of 2 an image stays under 8,000 px tall. */
const MAX_PAGE_HEIGHT = 4000;
const PIXEL_RATIO = 2;

function cell(text: string, className: string, tag: "td" | "th" = "td") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function buildPage(rows: readonly ResultRow[]) {
  const page = document.createElement("div");
  page.className = "sort-exportPage";
  const table = document.createElement("table");
  table.className = "sort-resultsTable";
  const head = table.createTHead();
  head.className = "sort-resultsHeaderContainer";
  const headRow = head.insertRow();
  headRow.append(
    cell("rank", "sort-resultsHeader", "th"),
    cell("options", "sort-resultsHeader", "th")
  );
  const body = table.createTBody();
  for (const { rank, value } of rows) {
    const row = body.insertRow();
    row.className = "sort-itemRow";
    row.append(
      cell(String(rank), "sort-leftItemRow"),
      cell(value, "sort-rightItemRow")
    );
  }
  page.append(table);
  return { page, table, body };
}

function addPageInfo(table: HTMLTableElement, text: string) {
  const footer = table.createTFoot();
  const row = footer.insertRow();
  const info = cell(text, "sort-exportPageInfo");
  info.colSpan = 2;
  row.append(info);
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export type PngPage = { blob: Blob; first: number; last: number };

/**
 * Renders `rows` as one or more PNG pages. Yields to the browser between
 * pages; `onProgress` reports rows rendered so far.
 */
export async function renderResultPages(
  rows: readonly ResultRow[],
  onProgress: (done: number, total: number) => void
): Promise<PngPage[]> {
  const stage = document.createElement("div");
  stage.className = "sort-exportStage";
  stage.setAttribute("aria-hidden", "true");
  document.body.append(stage);
  const pages: PngPage[] = [];
  let fontEmbedCSS: string | undefined;
  try {
    let start = 0;
    while (start < rows.length) {
      const { page, table, body } = buildPage(
        rows.slice(start, start + PNG_PAGE_ROWS)
      );
      stage.replaceChildren(page);
      // Long items wrap; keep only the rows that fit the height budget.
      const limit = table.getBoundingClientRect().top + MAX_PAGE_HEIGHT;
      let count = body.rows.length;
      while (
        count > 1 &&
        body.rows[count - 1].getBoundingClientRect().bottom > limit
      ) {
        count--;
      }
      while (body.rows.length > count) body.deleteRow(-1);
      const first = start + 1;
      const last = start + count;
      if (first > 1 || last < rows.length) {
        addPageInfo(
          table,
          `Ranks ${rows[start].rank}–${rows[last - 1].rank} · items ${first.toLocaleString()}–${last.toLocaleString()} of ${rows.length.toLocaleString()}`
        );
      }
      // Fonts are the same for every page: embed them once.
      fontEmbedCSS ??= await getFontEmbedCSS(page);
      const blob = await toBlob(page, {
        pixelRatio: PIXEL_RATIO,
        cacheBust: true,
        fontEmbedCSS,
      });
      if (!blob) throw new Error("The browser could not draw the image.");
      pages.push({ blob, first, last });
      start = last;
      onProgress(start, rows.length);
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
 * pages saved.
 */
export async function downloadResultsPng(
  rows: readonly ResultRow[],
  onProgress: (done: number, total: number) => void
) {
  const pages = await renderResultPages(rows, onProgress);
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
    download(zipStore(entries), `${name}.zip`);
  }
  return pages.length;
}
