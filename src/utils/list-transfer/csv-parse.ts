import { CsvError, parse } from "csv-parse/browser/esm/sync";
import type {
  AdapterOptions,
  AdapterResult,
} from "@/utils/list-transfer/adapters";
import {
  type ImportIssue,
  LIST_TRANSFER_LIMITS,
  sourceTitle,
  validateDraft,
} from "@/utils/list-transfer/schema";

const error = (
  code: string,
  message: string,
  sourceRecord?: number
): ImportIssue => ({
  severity: "error",
  code,
  message,
  ...(sourceRecord === undefined ? {} : { sourceRecord }),
});

/** The same reader is imported on idle by the dialog and directly by the worker. */
export function parseCsv(text: string, options: AdapterOptions): AdapterResult {
  const records: number[] = [];
  const notices: ImportIssue[] = [];
  const rows: string[][] = [];
  let record = 0;
  let blank = 0;
  let overflow = false;
  const header = options.header ?? true;
  try {
    parse(text, {
      bom: true,
      relax_column_count: true,
      on_record: (row: string[]) => {
        record++;
        if (row.every((cell) => cell === "")) {
          blank++;
          return null;
        }
        if (rows.length >= LIST_TRANSFER_LIMITS.maxItems + (header ? 1 : 0)) {
          overflow = true;
          throw new Error("Item limit exceeded");
        }
        rows.push(row);
        records.push(record);
        return null;
      },
    });
  } catch (cause) {
    if (!overflow && !(cause instanceof CsvError)) throw cause;
    const issue = overflow
      ? error("max_length", "Include at most 1,000 items.")
      : error(
          "csv_syntax",
          `Malformed CSV near record ${record + 1}. Check quotes and separators.`,
          record + 1
        );
    return { success: false, format: "csv", issues: [issue] };
  }
  if (blank)
    notices.push({
      severity: "info",
      code: "empty_records",
      message: `${blank} empty record(s) omitted.`,
    });
  const first = rows[0] || [];
  const columns = first.map((cell, index) =>
    header
      ? `${index + 1}: ${cell || "Unnamed column"}`
      : `Column ${index + 1} (${cell})`
  );
  const uniqueHeader = (name: RegExp) => {
    if (!header) return;
    const matches = first.flatMap((cell, index) =>
      name.test(cell) ? [index] : []
    );
    if (matches.length === 1) return matches[0];
  };
  const itemColumn =
    options.itemColumn ??
    (first.length === 1 ? 0 : uniqueHeader(/^(value|item|name)$/i));
  const titleColumn =
    options.titleColumn === null
      ? undefined
      : (options.titleColumn ?? uniqueHeader(/^title$/));
  const metadata = { format: "csv", columns, itemColumn, titleColumn } as const;
  for (let index = 1; index < rows.length; index++) {
    if (rows[index].length !== first.length)
      return {
        success: false,
        ...metadata,
        issues: [
          error(
            "csv_width",
            `Record ${records[index]} has ${rows[index].length} cells; expected ${first.length}. Correct the source CSV.`,
            records[index]
          ),
        ],
      };
  }
  const validColumn = (index: number) =>
    Number.isInteger(index) && index >= 0 && index < first.length;
  if (itemColumn === undefined || !validColumn(itemColumn))
    return {
      success: false,
      ...metadata,
      issues: [
        ...notices,
        error("csv_mapping", "Choose the column containing your items."),
      ],
    };
  if (titleColumn !== undefined && !validColumn(titleColumn))
    return {
      success: false,
      ...metadata,
      issues: [
        error(
          "csv_mapping",
          "Choose a valid title column or use the fallback title."
        ),
      ],
    };
  const data = header ? rows.slice(1) : rows;
  const sourceRecords = header ? records.slice(1) : records;
  const titles =
    titleColumn === undefined
      ? []
      : [
          ...new Set(
            data.map((row) => row[titleColumn]).filter((cell) => cell.trim())
          ),
        ];
  if (titles.length > 1)
    notices.push(
      error(
        "csv_titles",
        "This CSV contains different titles. Enter or choose a preview title before replacing the list."
      )
    );
  const unused = columns.filter(
    (_, index) => index !== itemColumn && index !== titleColumn
  );
  if (unused.length)
    notices.push({
      severity: "info",
      code: "unused_columns",
      message: `Unused columns: ${unused.join(", ")}.`,
    });
  const validation = validateDraft({
    title: titles.length === 1 ? titles[0] : sourceTitle(options.filename),
    items: data.map((row) => ({ value: row[itemColumn] })),
  });
  return {
    ...validation,
    ...(titles.length > 1 && { success: false as const }),
    validation,
    ...metadata,
    records: sourceRecords,
    titles,
    issues: [
      ...notices,
      ...validation.issues.map((issue) => {
        const index = issue.path?.[1];
        return typeof index === "number"
          ? { ...issue, sourceRecord: sourceRecords[index] }
          : issue;
      }),
    ],
  };
}
