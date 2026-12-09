# List import/export

Status: Draft implementation spec; proposed defaults for review

Date: 2026-09-15

Implementation progress: [v3.1.0 checklist](list-import-export-todo.md)

## 1. Recommendation

Support **one canonical, versioned JSON format** for reliable backups and
round-trip transfers, plus **CSV and plain text** for everyday interoperability.
Accept files and pasted content, and preview imports before applying them.

Flexible input should be an adapter into the canonical list model. It should not
make the saved format ambiguous. Most useful inputs—spreadsheet columns, one item
per line, and bulleted lists—can be parsed deterministically in the browser.

## 2. Goals and scope

### V1

- Import one list from a UTF-8 JSON, CSV, or TXT file, or from pasted text.
- Export the current list as JSON, CSV, or TXT without creating a share link.
- Preserve title, item values, duplicates, and item order exactly in native JSON.
- Let users review and edit parsed content, then replace the current draft or
  append items to it.
- Work for anonymous users, matching the existing list creation flow.
- Keep deterministic parsing and download generation client-side.

### Follow-up scope

- Ranked-result exports/imports with explicit tie semantics.
- Multiple-list archives, spreadsheet workbooks, document/image extraction, and
  imports from remote URLs.
- Synchronizing existing share links. (Restoring an in-progress sort now ships as
  optional `progress` in native JSON version 2, kept on the device only; see
  `docs/list-import-export.md`.)

In this spec, a **list** means its title and ordered input items. It does not mean
the final ranking. An export made while sorting contains the original input list;
the UI must name that action “Export input list.”

## 3. Existing implementation and implications

| Area                 | Current implementation                                                                                                    | Implication                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Draft state          | `src/routes/index.tsx` owns `title`, `list`, and local UUIDs.                                                             | Apply imports through a single route-level callback.                                       |
| Editing and creation | `src/components/Setup.tsx` edits items and calls `listing.create` on Start.                                               | Import prepares a draft; Start retains responsibility for persistence.                     |
| Share-link identity  | The home route tracks `currentListData`, `appliedLabel`, `getListOnce`, and `initialListSize`.                            | Imported drafts must detach from the old server list, even when item counts match.         |
| Title editing        | `src/components/ListTitleEdit.tsx` updates the server when a label is present.                                            | Detach imported drafts before allowing title edits, so they cannot rename the source list. |
| Storage              | `src/db/schema.ts` stores a title of up to 255 characters and item text. `listing.get` orders items by ascending item ID. | The transfer format needs no database IDs; persistence must preserve input order.          |
| API                  | `src/backend/router/listing.ts` uses tRPC, Valibot, and a transaction for creation.                                       | Reuse the existing create procedure with shared validation.                                |
| Results              | `src/components/Sort.tsx` holds sorting state and derives dense ranks with ties locally.                                  | Do not infer ranking from array order in a list export.                                    |
| Existing download    | `src/components/DownloadAsPngButton.tsx` exports a rendered results image.                                                | Structured list downloads use list state rather than the rendered results table.           |

No database migration, file storage service, or new API endpoint is required for
V1.

## 4. Canonical format: Misorter List v1

Suggested filename: `<sanitized-title>.misorter.json`

Media type: `application/json;charset=utf-8`

```json
{
  "format": "misorter-list",
  "version": 1,
  "title": "Favorite TWICE songs: THIS IS FOR + member solos",
  "items": [
    { "value": "THIS IS FOR" },
    { "value": "MARS" },
    { "value": "MEEEEEE (NAYEON)" }
  ]
}
```

The [complete native sample](../public/examples/twice-this-is-for.misorter.json)
includes all 14 THIS IS FOR album tracks and the nine member solo songs released
on TEN: The Story Goes On.

### Contract

- `format` must equal `misorter-list`; `version` must be the integer `1`.
- `title` and `items` are required. Each item must have a string `value`.
- Array order is input order, not rank. Duplicate values are valid, separate items.
- Preserve string content exactly, including surrounding whitespace, Unicode,
  punctuation, and embedded line breaks. Validate nonblank content without
  trimming the stored value.
- Generate new browser UUIDs when applying an import. Generate a new server label
  only if the user subsequently creates a shareable list.
- Do not export or restore database IDs, browser UUIDs, share labels, visits,
  timestamps, credentials, or sort-engine state.
- V1 objects are strict: report unknown fields with their paths rather than
  silently dropping potentially meaningful data. Future contract changes require
  a new version and a deliberate reader implementation.
- Recognize the format/version before validating its remaining fields. An unknown
  version gets “This file uses an unsupported Misorter format version.” Do not
  reinterpret an unsupported or malformed native file as text.
- Emit UTF-8, two-space-indented JSON with a trailing newline. Import accepts
  ordinary JSON whitespace and an optional leading UTF-8 BOM.

**Round-trip guarantee:** for every V1-valid draft, exporting and reimporting JSON
preserves the title and ordered sequence of item values exactly. Local/server
identity is intentionally new.

## 5. Interoperability formats

### CSV

Use a CSV parser that handles quoted fields, escaped double quotes, embedded
newlines, CRLF/LF record endings, and an optional UTF-8 BOM. Do not split records on
commas or newline characters manually. Prefer a small, maintained,
browser-compatible parser; select and pin it during implementation.

The documented export shape is:

```csv
title,value
Favorite games,Hades
Favorite games,Outer Wilds
Favorite games,Disco Elysium
```

- Export a `title,value` header and repeat the title in every item row. Preserve
  item order and duplicates; use standard quoting and CRLF record endings.
- Import this shape directly. A mapped title column may contain repeated identical
  nonblank titles; conflicting titles require the user to choose a title in the
  preview. Do not split the input into multiple lists.
- For other CSV files, expose a header-row toggle and an item-column selector.
  Suggest a column named `value`, `item`, or `name` (case-insensitive) only when the
  match is unambiguous. If there is exactly one column, select it automatically.
  Require a selection for ambiguous multi-column input.
- A title-column selector is optional; default to the exact `title` header when
  present. Otherwise use the fallback title described below.
- Preserve selected cell values. Ignore wholly empty records and report their
  count. A record with an empty/whitespace-only selected item cell is an error
  until corrected or explicitly removed. Report unused columns in the preview.
- Unclosed quotes and inconsistent record widths are errors with record locations.
  Do not guess how to repair them.
- V1 supports comma-delimited CSV. TSV/semicolon delimiter selection can be added
  later; users can already paste a single spreadsheet column as plain text.
- Export for spreadsheet use: prefix cells beginning with `=`, `+`, `-`, `@`, tab,
  CR, or LF (including formula markers after leading whitespace) with an apostrophe.
  Apply this to titles and values before CSV quoting. When this changes content,
  explain in the export dialog that JSON preserves exact text. CSV import must not
  automatically strip apostrophes, which may be part of the original value.

CSV is the spreadsheet-friendly option; native JSON is the exact backup format.

### Plain text and pasted lists

- Default to one nonblank line per item. Normalize CRLF/CR line endings to LF for
  splitting, omit blank lines, and report how many were omitted.
- Preserve each remaining line's text by default. Commas, semicolons, and tabs
  inside a line are literal text; never guess that they separate items.
- Offer an explicit “Remove list markers” option, off by default. Remove at most
  one leading bullet (`-`, `*`, `•`) or numeric marker (`1.`, `1)`) followed by
  whitespace, allowing leading indentation. Show the transformed values in the
  preview. Do not remove punctuation elsewhere or interpret Markdown formatting.
- Do not infer a title from the first line or filename contents beyond the
  fallback rule. Every nonblank line is an item unless the user removes it.
- TXT export writes item values only, separated by LF with a final newline.
  Describe it as “Items only; title not included.”
- If any item contains CR/LF, disable TXT export with an explanation and direct
  users to JSON or CSV. Never split one stored item into multiple exported items.

### Format selection and fallback title

- The dialog offers Auto, Misorter JSON, CSV, and Plain text.
- In Auto mode, known file extensions select the parser. For pasted content or
  unknown extensions, a leading `{` or `[` selects JSON; otherwise use plain
  text. Pasted CSV requires selecting CSV. Do not use comma guessing.
- JSON input must match the native contract in V1. Bare arrays and unrelated JSON
  objects get an explanation and an example of the supported shape.
- Treat MIME type as a hint; files often have an empty or generic type. Reject
  invalid UTF-8 and clearly binary inputs with an actionable message.
- Without an imported title, use the filename minus its extension, or `misorter`
  for pasted content. Titles remain editable. An invalid filename-derived title
  needs correction rather than silent truncation.

## 6. Validation and limits

Proposed V1 limits, shared between import preview, export, and server creation:

| Constraint              | Limit / behavior                                   |
| ----------------------- | -------------------------------------------------- |
| Raw file or pasted text | At most 1 MiB (1,048,576 UTF-8 bytes)              |
| Items per draft         | 1–1,000; at least 2 to start sorting/create a list |
| Title                   | Nonblank, at most 255 Unicode code points          |
| Item value              | Nonblank, at most 2,000 Unicode code points        |
| Canonical JSON output   | At most 1 MiB, including serialization overhead    |

- Check file byte size before reading; use actual encoded byte size for pasted
  content. Bound parsing before allocating an unbounded number of preview rows.
- Validate the resulting canonical document size after parsing or edits as well,
  so a valid draft's JSON export can always be imported under the same limits.
- Use schema-based validation and schema-derived TypeScript types. The current
  routers use Valibot; share that validation rather than maintaining divergent
  client/server rules. Measure code points consistently, including emoji.
- Validate the combined list for append mode, including its retained title.
- Keep duplicate items by default. Show their count as information; do not
  deduplicate or normalize Unicode/case automatically.
- Never truncate long titles, items, or excess rows. Show errors with field/row
  locations, retaining the source and editable preview where possible.
- Reject NUL characters. Render imported content as text, including strings that
  look like HTML or URLs; do not inject markup or fetch item URLs.
- Existing lists may exceed these new limits. They remain readable; export reports
  incompatible fields and lets users return to editing. The round-trip guarantee
  applies to valid drafts, not arbitrary legacy records.

## 7. User flows

### Import

1. Add an **Import list** action beside the setup controls. Open a dialog with file
   selection and a paste textarea, a format selector, and a downloadable example.
2. Parse locally into a temporary preview. Reading/parsing never changes the active
   list, navigates, creates a visit, or writes to the server.
3. Show the detected/selected format, editable title, item count, editable item
   rows, source row/line references, and validation messages. Allow removing rows;
   embedded line breaks must be visible and editable as part of a single item.
4. If a draft already exists, offer **Replace current list** (default) and **Append
   items**. Replace uses the preview title and items; append preserves the current
   title and appends imported items after existing items. State the resulting item
   count and action in the primary button.
5. Enable **Use imported list** only when the final draft is valid. This click
   applies the preview; do not require another confirmation dialog.
6. Apply all state changes together and return focus to the setup list. The user
   can edit, export, or click Start using the existing creation flow.

Cancel leaves the current list and URL untouched. Parser errors preserve the
source for correction. If the user selects another file, changes format/options,
or closes the dialog while work is pending, ignore stale parse results. Re-parsing
explicitly rebuilds the preview from the source; communicate that preview edits
will be replaced.

Disable import while the initial list is loading or a list/title save is pending.
Offer import only in setup; during sorting, users can return through the existing
Back flow to edit or import.

### Applying a draft safely

Implement one route-level `applyImportedList` handler that:

- Generates UUIDs for imported rows; append retains IDs of existing rows.
- Sets the final title/list, clears the pending item input, exits title edit mode,
  and sets `startSort` to false.
- Sets `getListOnce` to false and `initialListSize` to its unsaved sentinel.
- Clears `currentListData`, `appliedLabel`, and any selected featured-list identity;
  resets `oldTitle` to the final draft title for local title cancellation.
- Removes the `list` search parameter with a history replacement, preserving other
  relevant search parameters. The imported content must not carry the old link's
  identity, including when append mode is used.
- Guards the server-to-draft effect so it only applies data whose label matches
  the currently requested URL label. A late response for the previous label must
  not overwrite the imported draft.

The next Start must create a new list even if the imported list has the same item
count as the previously loaded list. Source-list query cache entries continue to
describe the source list; do not seed them with imported content.

### Export

- Add **Export list** in setup and **Export input list** alongside sharing controls
  in `Sort.tsx`. Pass the current title and input items through props.
- Open a small format selector: **Misorter JSON — exact backup** (default),
  **CSV — spreadsheet**, and **Plain text — items only**.
- Export from the latest committed React state, including edits to a loaded list.
  Update the current `contentEditable` item handling to use immutable state updates
  on input; its existing keydown mutation can otherwise miss the final typed value
  or a pasted edit. Commit active editor changes before taking the export snapshot.
- Create a UTF-8 Blob and trigger a download using an object URL. Sanitize filename
  path separators/control characters, bound its length, and fall back to
  `misorter-list`. Revoke object URLs after use.
- Disable export for an empty or invalid draft with a specific reason. Preserve
  the draft if download generation fails and allow retry.
- Check each serialized download against the raw import byte limit. If CSV's
  repeated title or escaping makes it too large, explain that and offer JSON.
- Export does not create a database record, call `listing.get`, or record a visit.

### UI conventions

Use Headless UI dialogs, buttons, fields, and inputs, with shared prefixed classes
in `src/styles/globals.css` and existing theme variables. Keep related dark and
responsive rules adjacent. Dialogs must have accessible names, keyboard support,
focus management, announced errors, and a usable mobile preview without horizontal
page scrolling. Use a bounded preview viewport/pagination for large imports.

## 8. Architecture and API integration

### Proposed files

| File                                   | Responsibility                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `src/utils/list-transfer/schema.ts`    | Versioned document schema, editable draft schema, limits, inferred types, and structured issues. |
| `src/utils/list-transfer/parse.ts`     | Format selection and deterministic JSON/CSV/text adapters with source locations.                 |
| `src/utils/list-transfer/serialize.ts` | JSON/CSV/TXT serialization and format-specific compatibility checks.                             |
| `src/utils/list-transfer/download.ts`  | Browser Blob download and filename cleanup.                                                      |
| `src/components/ListImportDialog.tsx`  | Source input, parser options, editable preview, replace/append selection.                        |
| `src/components/ListExportDialog.tsx`  | Format selection, compatibility messages, and download action.                                   |
| `src/routes/index.tsx`                 | Import application and server/draft identity handling.                                           |
| `src/components/Setup.tsx`             | Entry points, reliable item editing, validation before Start.                                    |
| `src/components/Sort.tsx`              | Input-list export entry point and title propagation.                                             |
| `src/backend/router/listing.ts`        | Reuse shared create/title validation and preserve item order.                                    |

Keep parser/serializer modules pure and usable without React, browser APIs,
database imports, or external calls. Pass only validated draft values into active
list state and persistence. Import source metadata belongs to the temporary preview,
not the portable document or database.

Use a discriminated parse result with an optional draft and structured issues:
each issue has `severity`, a stable `code`, `message`, and, where available,
`path`, `sourceLine`, or `sourceRecord`. Errors block apply; informational notices
such as duplicate counts or skipped blank lines do not. Syntax errors may have no
draft; field validation errors should keep an editable candidate.

### Existing tRPC procedures

- `listing.create` remains `{ title: string, items: { value: string }[] }` and
  returns the existing `{ label, title, items }` shape. Import-only fields and file
  contents never reach this procedure.
- Validate create requests server-side with the shared draft rules, a two-item
  minimum, and the canonical serialized-size limit. Manual entry uses the same
  preflight rules, so imports do not introduce an inconsistent validation path.
- Reuse the title rule in `listing.updateTitle` and the title editor.
- Retain atomic listing/item insertion and request-scoped `getDb()`. Persist input
  order so a later `listing.get` produces the same sequence; explicitly order the
  creation response by inserted item ID instead of assuming SQL `RETURNING` order.
- Expected validation failures use tRPC `BAD_REQUEST` with actionable messages;
  unexpected persistence failures surface as internal failures through the existing
  error path. Never partially save an invalid import.
- Creation generates a fresh label. Seed only the new label's query cache on
  success if following the existing home-route cache pattern. Any touched mutation
  that changes cached entities must invalidate/refresh related keys, including
  not-found cleanup paths.
- Keep nonblocking cache/analytics side effects in `ctx.waitUntil(...)`, logging
  and swallowing background failures. Persistence itself is awaited.

## 9. Implementation sequence

1. **Portable contract:** implement shared schemas/limits, JSON parser/serializer,
   and round-trip fixtures. Publish a native sample and machine-readable JSON Schema
   derived from or verified against runtime validation.
2. **Core UI:** implement local JSON import/export, editable preview, draft
   detachment, reliable state edits, and the input-list export action while sorting.
3. **Flexible deterministic adapters:** add CSV mapping, text parsing/list-marker
   options, CSV/TXT exports, and format-specific messages.
4. **Persistence alignment:** share creation/title validation, confirm stable item
   order, and verify the loaded-list/import/Start flow end to end.
5. **Release documentation:** document formats, limits, title/order preservation,
   and the distinction between input lists and sorting results. Make samples
   accessible from the import dialog.
6. **Later:** scope ranked-result portability as a separate addition.

## 10. Acceptance criteria and verification

### Required test-writing prompt

Follow [the contract-first test-writing prompt](test-writing-prompt.md) for every
milestone. Design scenarios and independent expected results from the business
rules before inspecting implementation logic. Implementation code may inform test
wiring, but never define the expected behavior.

Map each case to a rule, a distinct plausible defect, and one owning test layer.
The acceptance criteria below describe observable guarantees, not a requirement to
create one test per bullet or repeat every scenario at every layer. Round trips
must be anchored by independent known fixtures; testing a parser against its own
serializer alone is insufficient. Do not add tests solely to increase coverage.

### Milestone 4 verification decision and cases

Update (2026-12-07): storage moved from PostgreSQL and Redis to Cloudflare D1 and
Workers KV. Read "PostgreSQL" and "Redis" below as the database and cache of that
date; the same unverified guarantees now apply to D1 batch atomicity and KV.

Decision (2026-09-16): accept milestone 4 using unit tests at the database/Redis
boundaries plus existing browser workflows with intercepted tRPC responses. Real
PostgreSQL rollback, persisted ordering/reload, and source-record immutability are
implementation assumptions, not verified guarantees or release blockers. Live
database/cache integration may be added later. This replaces the original mandatory
real-database verification requirement for this milestone only.

Cases below derive from sections 6–8. Detailed validation boundaries remain in the
pure contract suite; unit tests exercise real router validation and handlers while
mocking external storage. They do not simulate PostgreSQL transaction correctness.

| Rule                  | Scenario and expected result                                                                                                                                | Plausible defect                                                    | Owner                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------- |
| Creation validation   | One item, blank item, or oversized canonical output returns BAD_REQUEST before database access                                                              | Server only checks types                                            | Router unit                   |
| Creation preservation | Whitespace/Unicode title and nonalphabetical duplicate items reach insertion unchanged under a new label; unordered returned rows become input order        | Trimming, deduplication, or assuming RETURNING order                | Router unit                   |
| Persistence failures  | Rejected item insertion or incomplete returned rows produces an internal failure rather than successful creation                                            | Swallowed error or partial success                                  | Router unit                   |
| Identity              | Loaded A → same-length import → local title edit → Start submits imported content for creation and uses new label B without a source-title mutation         | Reused source identity                                              | Browser, intercepted API      |
| Manual preflight      | Invalid manual draft stays in setup with an error and sends no create; correction permits Start                                                             | Import-only validation                                              | Browser                       |
| Title validation      | Blank/overlong/NUL title fails before storage; valid whitespace/Unicode reaches storage unchanged                                                           | Trimming or divergent rules                                         | Router unit + browser         |
| Cache boundaries      | Rename schedules exact refreshed content; missing record before/after update schedules deletion; pending/failed refresh does not fail a successful mutation | Stale data, blocking cache work, or uncaught background rejection   | Router unit                   |
| Legacy compatibility  | Oversized stored values remain readable; export reports the affected field without truncation                                                               | Applying creation validation to reads or silently shortening values | Router unit + export contract |

### Observable acceptance criteria

Meaningful automated coverage for the applicable milestone:

- JSON export → import preserves the exact title, order, and duplicate values,
  including emoji, combining characters, quotes, whitespace, and embedded newlines.
- Unsupported versions, wrong types, missing/unknown fields, invalid UTF-8, NUL,
  empty items, and byte/character/item-count boundaries produce useful errors.
- CSV handles BOMs, commas, escaped quotes, multiline fields, optional headers,
  column mapping, conflicting titles, empty records, and malformed records.
- CSV export handles formula-like cells as documented; JSON retains exact values.
- Text parsing preserves literal punctuation, skips blank lines visibly, and
  removes supported prefixes only when the option is selected. TXT export refuses
  embedded item line breaks.
- Append validates the combined count/size and keeps the existing title/order.
- Cancel, parse failure, and stale async parse results do not change the active
  draft. Editing a preview revalidates it before application.
- Importing into a loaded share link, including a same-length replacement, clears
  its identity; a subsequent title edit cannot update the source and Start creates
  a new label. A late source query cannot restore the original list.
- Export includes the latest typed/pasted edit and works without a share label.
  Import/export require a connection to load their code on first use in the current
  document. Once each feature has loaded, parsing, preview, copying, and downloading
  run locally and work offline, without list create/get/visit requests. A failed
  first-use download preserves the draft and URL and offers retry after reconnecting.
  Reloading the document does not guarantee offline readiness. This narrowing of the
  original eager-loading guarantee was approved on 2026-09-28; see
  [frontend efficiency](frontend-efficiency.md#3-review-decision-offline-first-use).
- A persisted imported list is intended to reload with the same title and item
  sequence. Invalid create requests are rejected server-side, and insertion
  failures are intended to roll back. Milestone 4's verification decision above
  defines the tested scope and the real-database assumptions.
- Completed sorting does not change the meaning of “Export input list.”

### Verification tooling

Use Bun's test runner for pure business-contract tests, consistent with the existing
Bun tooling; add a focused test script when implementing. Cover state/persistence
guarantees at real integration boundaries; mocked transactions cannot prove
rollback. Browser coverage should exercise user workflows and actual downloads,
with keyboard/mobile/light-dark checks appropriate to the UI changes.
Run the relevant tests, TypeScript checks, `bun run lint`, `bun run build`, and
`bun run build:worker` as implementation checks. This spec-only change requires
Markdown formatting/link review rather than application tests.

## 11. Product decisions to revisit

- **Formats:** native JSON, CSV, and plain text, all parsed in the browser.
- **Import destination:** local draft with replace/append; persistence happens on
  Start, as it does today.
- **Limits:** 1,000 items, 2,000 code points per item, and 1 MiB per native document.
  Revisit based on representative lists and browser/sorting performance.
- **Results:** input-list portability first; ranked results need a distinct
  versioned contract with ties and their own import behavior.
