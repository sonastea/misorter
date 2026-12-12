import * as v from "valibot";
import type { SortProgress } from "@/utils/sort-progress";

export const LIST_TRANSFER_LIMITS = {
  maxBytes: 1_048_576,
  maxItems: 1_000,
  maxTitleCodePoints: 255,
  maxItemCodePoints: 2_000,
} as const;

export type ImportIssue = {
  severity: "error" | "info";
  code: string;
  message: string;
  path?: (string | number)[];
  sourceLine?: number;
  sourceRecord?: number;
};

const messages = {
  blank: "Enter a nonblank value.",
  nul: "NUL characters are not supported.",
  title_length: "Title must contain at most 255 Unicode code points.",
  item_length: "Item must contain at most 2,000 Unicode code points.",
  canonical_size:
    "The native JSON document must be at most 1 MiB (1,048,576 bytes).",
  progress_codes:
    "Sort progress may only use the letters l, b, n and r, one per battle.",
} as const;

/**
 * Same result as `[...text].length <= max` (a surrogate pair is one code
 * point, a lone surrogate is one) without allocating an array per string.
 */
const hasAtMostCodePoints = (text: string, max: number): boolean => {
  const length = text.length;
  if (length <= max) return true;
  if (length > 2 * max) return false;
  let count = 0;
  for (let i = 0; i < length; i++) {
    if (++count > max) return false;
    const high = text.charCodeAt(i);
    if (high >= 0xd800 && high <= 0xdbff && i + 1 < length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) i++;
    }
  }
  return true;
};

const textSchema = (max: number, message: string) =>
  v.pipe(
    v.string(),
    v.check((text) => text.trim().length > 0, messages.blank),
    v.check((text) => !text.includes("\0"), messages.nul),
    v.check((text) => hasAtMostCodePoints(text, max), message)
  );

export const ListTitleSchema = textSchema(
  LIST_TRANSFER_LIMITS.maxTitleCodePoints,
  messages.title_length
);
export const ListItemSchema = v.strictObject({
  value: textSchema(
    LIST_TRANSFER_LIMITS.maxItemCodePoints,
    messages.item_length
  ),
});
const draftEntries = {
  title: ListTitleSchema,
  items: v.pipe(
    v.array(ListItemSchema),
    v.minLength(1, "Include at least one item."),
    v.maxLength(LIST_TRANSFER_LIMITS.maxItems, "Include at most 1,000 items.")
  ),
};

/**
 * Sort progress as written in a version 2 document: one letter per battle
 * (l left, b both, n no opinion, r right). `redo` holds steps after a jump
 * back in history. Replaying the decisions over the items rebuilds the sort.
 */
export type NativeProgress = { decisions: string; redo?: string };

/**
 * The single canonical encoding used by size validation and JSON export.
 * Without progress it is a version 1 document, so lists that were never
 * sorted stay readable by version 1 readers.
 */
export function encodeNativeJson(
  draft: { title: string; items: { value: string }[] },
  progress?: NativeProgress
): string {
  return `${JSON.stringify(
    {
      format: "misorter-list",
      version: progress ? 2 : 1,
      title: draft.title,
      items: draft.items.map(({ value }) => ({ value })),
      ...(progress && { progress }),
    },
    null,
    2
  )}\n`;
}

export const utf8ByteLength = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

export const sourceTitle = (filename?: string) =>
  filename ? filename.replace(/\.[^.]*$/, "") : "misorter";

/** Bound the raw input before decoding, on the page and in the CSV worker. */
export function decodeSource(
  source: string | Uint8Array
): string | ImportIssue {
  const size =
    typeof source === "string" ? utf8ByteLength(source) : source.byteLength;
  if (size > LIST_TRANSFER_LIMITS.maxBytes)
    return {
      severity: "error",
      code: "input_size",
      message: "Import at most 1 MiB (1,048,576 UTF-8 bytes).",
    };
  try {
    const text =
      typeof source === "string"
        ? source
        : new TextDecoder("utf-8", { fatal: true }).decode(source);
    return text.replace(/^\uFEFF/, "");
  } catch {
    return {
      severity: "error",
      code: "invalid_utf8",
      message: "Save the file as UTF-8 text and try again.",
    };
  }
}

/** Retain decoded text for format detection even when it contains binary data. */
export function readListSource(source: string | Uint8Array): {
  text: string;
  issue?: ImportIssue;
} {
  const text = decodeSource(source);
  if (typeof text !== "string") return { text: "", issue: text };
  // Tab and line endings remain valid text.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text))
    return {
      text,
      issue: {
        severity: "error",
        code: text.includes("\0") ? "nul" : "binary",
        message:
          "Choose a UTF-8 text file without NUL or binary control characters.",
      },
    };
  return { text };
}

const fitsCanonicalSize = (
  draft: { title: string; items: { value: string }[] },
  progress?: NativeProgress
) =>
  utf8ByteLength(encodeNativeJson(draft, progress)) <=
  LIST_TRANSFER_LIMITS.maxBytes;

export const ListDraftSchema = v.pipe(
  v.strictObject(draftEntries),
  v.check((draft) => fitsCanonicalSize(draft), messages.canonical_size)
);
const ProgressSchema = v.strictObject({
  decisions: v.pipe(v.string(), v.regex(/^[lbnr]*$/, messages.progress_codes)),
  redo: v.optional(
    v.pipe(v.string(), v.regex(/^[lbnr]+$/, messages.progress_codes))
  ),
});
const nativeFormat = v.literal("misorter-list");
export const NativeListSchema = v.pipe(
  v.variant("version", [
    v.strictObject({
      format: nativeFormat,
      version: v.literal(1),
      ...draftEntries,
    }),
    v.strictObject({
      format: nativeFormat,
      version: v.literal(2),
      ...draftEntries,
      progress: v.optional(ProgressSchema),
    }),
  ]),
  v.check(
    (document) =>
      fitsCanonicalSize(
        document,
        document.version === 2 ? document.progress : undefined
      ),
    messages.canonical_size
  )
);
export const CreateListSchema = v.pipe(
  ListDraftSchema,
  v.check(
    (draft) => draft.items.length >= 2,
    "Include at least two items to start sorting."
  )
);
export type ListDraft = v.InferOutput<typeof ListDraftSchema>;

export type DraftResult =
  | {
      success: true;
      draft: ListDraft;
      issues: ImportIssue[];
      /** From a version 2 document; it fits `draft.items` exactly. */
      progress?: SortProgress;
    }
  | { success: false; draft?: ListDraft; issues: ImportIssue[] };

export function validationIssues(
  issues: readonly v.BaseIssue<unknown>[]
): ImportIssue[] {
  return issues.map((issue) => ({
    severity: "error",
    code:
      Object.entries(messages).find(
        ([, message]) => message === issue.message
      )?.[0] ?? issue.type,
    message: issue.message,
    path: issue.path?.map(({ key }) =>
      typeof key === "number" ? key : String(key)
    ),
  }));
}

// Keep repairable values without accepting unknown metadata into the draft.
const CandidateSchema = v.object({
  title: v.string(),
  items: v.pipe(
    v.array(v.object({ value: v.string() })),
    v.maxLength(LIST_TRANSFER_LIMITS.maxItems)
  ),
});

export function editableCandidate(input: unknown): ListDraft | undefined {
  const result = v.safeParse(CandidateSchema, input);
  return result.success ? result.output : undefined;
}

export function validateDraft(input: unknown): DraftResult {
  const result = v.safeParse(ListDraftSchema, input);
  return result.success
    ? { success: true, draft: result.output, issues: [] }
    : {
        success: false,
        draft: editableCandidate(input),
        issues: validationIssues(result.issues),
      };
}
