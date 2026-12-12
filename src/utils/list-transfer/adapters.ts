import { parseNativeJson } from "@/utils/list-transfer/parse";
import {
  type DraftResult,
  LIST_TRANSFER_LIMITS,
  readListSource,
  sourceTitle,
  validateDraft,
} from "@/utils/list-transfer/schema";

export type TransferFormat = "json" | "csv" | "text";
export type ImportFormat = "auto" | TransferFormat;
export type AdapterOptions = {
  format?: ImportFormat;
  filename?: string;
  header?: boolean;
  itemColumn?: number;
  titleColumn?: number | null;
  removeMarkers?: boolean;
};
export type AdapterResult = DraftResult & {
  format: TransferFormat;
  /** Draft validation before adding source locations and import notices. */
  validation?: DraftResult;
  records?: number[];
  columns?: string[];
  itemColumn?: number;
  titleColumn?: number;
  titles?: string[];
};

/** The CSV reader's own chunk could not be fetched (for example offline). */
export class ParserUnavailableError extends Error {
  constructor() {
    super("The CSV reader could not be loaded.");
    this.name = "ParserUnavailableError";
  }
}

let csvParser: Promise<typeof import("./csv-parse")> | undefined;

/** Warm the reader on idle for offline use. A failed fetch can be retried. */
export function loadCsvParser() {
  csvParser ??= import("./csv-parse").catch(() => {
    csvParser = undefined;
    throw new ParserUnavailableError();
  });
  return csvParser;
}

export function detectFormat(
  text: string,
  options: AdapterOptions
): TransferFormat {
  if (options.format && options.format !== "auto") return options.format;
  const extension = options.filename?.split(".").pop()?.toLowerCase();
  if (extension === "json" || extension === "csv") return extension;
  if (extension === "txt") return "text";
  return /^[\s\uFEFF]*[[{]/u.test(text) ? "json" : "text";
}

export async function parseList(
  source: string | Uint8Array,
  options: AdapterOptions = {}
): Promise<AdapterResult> {
  const { text, issue } = readListSource(source);
  const format = detectFormat(text, options);
  if (issue) return { success: false, format, issues: [issue] };
  if (format === "csv") return (await loadCsvParser()).parseCsv(text, options);
  if (format === "json") {
    const result = parseNativeJson(text);
    return {
      ...result,
      format,
      records: result.draft?.items.map((_, index) => index),
    };
  }

  const records: number[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  // A final line terminator does not create another source line.
  if (lines[lines.length - 1] === "") lines.pop();
  let blank = 0;
  const items: { value: string }[] = [];
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) {
      blank++;
      continue;
    }
    if (items.length === LIST_TRANSFER_LIMITS.maxItems)
      return {
        success: false,
        format,
        issues: [
          {
            severity: "error",
            code: "max_length",
            message: "Include at most 1,000 items.",
          },
        ],
      };
    const value = options.removeMarkers
      ? line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/u, "")
      : line;
    items.push({ value });
    records.push(index + 1);
  }
  const validation = validateDraft({
    title: sourceTitle(options.filename),
    items,
  });
  const issues = validation.issues.map((issue) => {
    const index = issue.path?.[1];
    return typeof index === "number"
      ? { ...issue, sourceLine: records[index] }
      : issue;
  });
  if (blank)
    issues.unshift({
      severity: "info",
      code: "blank_lines",
      message: `${blank} blank line(s) omitted.`,
    });
  return { ...validation, validation, format, records, issues };
}
