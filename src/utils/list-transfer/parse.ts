import * as v from "valibot";
import {
  type DraftResult,
  editableCandidate,
  type ImportIssue,
  LIST_TRANSFER_LIMITS,
  NativeListSchema,
  type NativeProgress,
  utf8ByteLength,
  validationIssues,
} from "@/utils/list-transfer/schema";
import { readBattle, replay } from "@/utils/sort-engine";
import { decodeDecisions, type SortProgress } from "@/utils/sort-progress";

const failure = (code: string, message: string): DraftResult => ({
  success: false,
  issues: [{ severity: "error", code, message }],
});

/** Native-only parser: failures never fall back to text or another adapter. */
export function parseNativeJson(source: string | Uint8Array): DraftResult {
  const bytes =
    typeof source === "string" ? utf8ByteLength(source) : source.byteLength;
  if (bytes > LIST_TRANSFER_LIMITS.maxBytes) {
    return failure(
      "input_size",
      "Import at most 1 MiB (1,048,576 UTF-8 bytes)."
    );
  }

  let text: string;
  try {
    text =
      typeof source === "string"
        ? source
        : new TextDecoder("utf-8", { fatal: true }).decode(source);
  } catch {
    return failure(
      "invalid_utf8",
      "Save the file as UTF-8 text and try again."
    );
  }
  if (text.includes("\0")) {
    return failure(
      "nul",
      "NUL characters are not supported. Choose a UTF-8 JSON file."
    );
  }

  let input: unknown;
  try {
    input = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return failure(
      "json_syntax",
      "Invalid JSON. Correct the JSON syntax and try again."
    );
  }
  if (
    typeof input !== "object" ||
    input === null ||
    !("format" in input) ||
    input.format !== "misorter-list"
  ) {
    return failure(
      "native_format",
      'Use a Misorter document, for example: {"format":"misorter-list","version":1,"title":"My list","items":[{"value":"Item"}]}'
    );
  }
  if ("version" in input && input.version !== 1 && input.version !== 2) {
    return failure(
      "unsupported_version",
      "This file uses an unsupported Misorter format version."
    );
  }

  const result = v.safeParse(NativeListSchema, input);
  if (!result.success) {
    return {
      success: false,
      draft: editableCandidate(input),
      issues: validationIssues(result.issues),
    };
  }
  const { title, items } = result.output;
  const duplicates =
    items.length - new Set(items.map(({ value }) => value)).size;
  const issues: ImportIssue[] = duplicates
    ? [
        {
          severity: "info",
          code: "duplicates",
          message: `${duplicates} duplicate item(s) preserved.`,
        },
      ]
    : [];
  const stored =
    result.output.version === 2 ? result.output.progress : undefined;
  const progress = stored && readProgress(items, stored);
  if (stored && progress === null) {
    issues.push({
      severity: "info",
      code: "progress_mismatch",
      message:
        "The sort progress in this file doesn't fit its items, so only the list was imported.",
    });
  }
  return {
    success: true,
    draft: { title, items },
    issues,
    ...(progress && { progress }),
  };
}

/**
 * Rebuilds what Resume shows from the decision letters. Undefined when there
 * is nothing to resume; null when the decisions don't fit these items (more
 * battles than a sort of this size takes, for example after hand edits).
 */
function readProgress(
  items: readonly { value: string }[],
  stored: NativeProgress
): SortProgress | null | undefined {
  // The schema allows only decision letters, so decoding cannot fail.
  const decisions = decodeDecisions(stored.decisions) ?? [];
  const redo = decodeDecisions(stored.redo ?? "") ?? [];
  if (decisions.length + redo.length === 0) return undefined;
  const eng = replay(items.length, decisions);
  if (!eng || !replay(items.length, [...decisions, ...redo])) return null;
  const { num, percent, finished } = readBattle(eng, items);
  return { decisions, redo, battle: num, percent, finished };
}
