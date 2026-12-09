# Import and export lists

Use **Import list** in setup to open a UTF-8 file or paste a list. No account is
required. Parsing, preview edits, and exports happen in your browser; they work
offline after the app has loaded. **Start** needs a connection to create a new
shareable list.

An exported list contains its **title and original ordered input items**, including
duplicates, never share-link identity. During sorting and on the results screen,
**Export input list** still exports that original input order, even if your final
ranking differs. If you've started sorting the list, a Misorter JSON export also
saves your [sort progress](#sort-progress) so you can resume it elsewhere; CSV and
TXT never include it.

## Import, review, and apply

1. Choose **Import list**. The paste box has focus, so you can start typing or
   press Ctrl/⌘+V straight away. You can also drop a `.json`, `.csv` or `.txt`
   file anywhere on the dialog, or use **Choose file**. A paste (any paste
   command) replaces the source unless you're adding to text already in the box
   or pasting into another field.
2. The list previews on its own: at once for a paste, file or option change, and
   after a short pause while you type. The source shrinks to a chip showing its
   size and the format it was read as; **Edit text**, **Replace file** and
   **Clear** change it.
3. **Read as** is Auto by default. Auto recognizes JSON, CSV and TXT file
   extensions. For pasted content or unknown extensions, a leading `{` or `[`
   selects JSON; other content is plain text. **Choose CSV for pasted CSV.**
   Commas alone never trigger CSV detection. CSV and plain text show their own
   options (header row, item and title columns, list markers).
4. Review the title and items. Edit any item in place or remove it; duplicates
   stay as separate items and are tagged. Problems show on their rows, and the
   summary counts how many rows need fixing. Large previews are paginated. If the
   source stops reading (for example, mid-edit), the last good preview stays,
   dimmed, and can't be imported until the source reads again. Reading the source
   again replaces your preview edits.
5. If you already have items, choose **Replace list** (the default) or **Add to
   list**. Replace uses the imported title and items. Add keeps the current title
   and adds items in source order after your existing items. The combined draft
   must fit the limits below.
6. Choose **Import _n_ items** (or **Add _n_ items**). Cancel leaves your existing
   list and URL untouched.

Applying an import creates a local draft and removes any previous list's share-link
identity. Editing that draft's title does not rename the source list. The next
**Start** creates a fresh share link. Save an export before leaving or reloading an
unsaved draft; importing does not itself persist it.

## Choose an export format

Open **Export list** in setup, or **Export input list** during/after sorting. Choose
a format, then download it or use **Copy to clipboard**. Clipboard access depends
on your browser's permissions. Export uses the latest item edits and does not
create a share link.

### Misorter JSON — exact backup

Choose JSON for backups and exact transfers. It preserves title and item text,
input order, duplicates, surrounding whitespace, Unicode, punctuation, and embedded
line breaks without trimming or normalization.

```json
{
  "format": "misorter-list",
  "version": 1,
  "title": "Favorite games",
  "items": [{ "value": "Hades" }, { "value": "Outer Wilds" }]
}
```

Downloads use `.misorter.json`, UTF-8, two-space indentation, and a final newline.
Import also accepts a leading UTF-8 BOM. All shown fields are required; unknown
fields, unrelated JSON, bare arrays, and unsupported versions are rejected rather
than interpreted as plain text. IDs and share labels are not included. The
document's `version` is independent of the app's version.

- [Download the full native example](../public/examples/twice-this-is-for.misorter.json)
  (also available directly in the import dialog).
- [Machine-readable JSON Schema](../public/schemas/misorter-list-v2.schema.json)
  (accepts version 1 and 2; the
  [version 1 schema](../public/schemas/misorter-list-v1.schema.json) is still served).

On a deployed app, these resources are served at
`/examples/twice-this-is-for.misorter.json` and
`/schemas/misorter-list-v2.schema.json`. The schema describes document structure
and field limits; runtime validation additionally enforces the UTF-8 byte limits
and checks that progress fits the items.

#### Sort progress

A list with no choices made exports as `version: 1`, exactly as above. Once you've
made a choice, JSON exports `version: 2` with a `progress` field:

```json
{
  "format": "misorter-list",
  "version": 2,
  "title": "Favorite games",
  "items": [{ "value": "Hades" }, { "value": "Outer Wilds" }],
  "progress": { "decisions": "r" }
}
```

`decisions` has one letter per battle in order: `l` left, `b` both, `n` no opinion,
`r` right. The optional `redo` holds steps after a jump back in history. To rewind,
delete letters from the end. Battles follow from the items and their order, so the
letters are all the app needs to rebuild the sort, its history, and its results. A
1,000-item sort takes at most 8,977 battles, so its progress stays under 9 KB.

Progress is kept only on your device; nothing is sent to the server. Importing a
version 2 file with **Replace**, and its items unchanged, saves the progress on this
device, and setup then offers **Resume** or **View results**. If this device already
has different progress for the same items, the preview asks which to keep: the
file's (the default) or this device's. Only the one you choose is kept. Editing or removing items in the preview, or
choosing **Add to list**, imports the list without its progress. If the progress doesn't
fit the file's items (for example, after hand edits), the list is imported alone
with a notice. If including progress would push the file past 1 MiB, the export
leaves it out and says so. Version 1 files import as before, with no progress.

### CSV — spreadsheet

CSV exports repeat the title on each row, preserve order and duplicates, use
standard quoting for commas/quotes/newlines, and use CRLF record endings:

```csv
title,value
Favorite games,Hades
Favorite games,Outer Wilds
```

On import, use the header-row toggle and item/title column selectors for other
layouts. Unambiguous `value`, `item`, or `name` headers can suggest the item column;
ambiguous columns require a selection. Conflicting titles require choosing a title
in the preview. Unused columns and wholly empty records are reported. Invalid
selected cells need editing or removal; malformed quotes and inconsistent record
widths need correction in the source. Only comma-delimited CSV is supported.

**Spreadsheet escaping changes some text:** exported title and item cells beginning
with `=`, `+`, `-`, `@`, tab, CR, or LF are prefixed with an apostrophe, including
formula markers after leading whitespace. Import preserves those apostrophes;
it does not undo the escaping. Use JSON when exact text must survive a round trip.

### Plain text — items only

Import treats each nonblank line as one item, normalizes CRLF/CR line endings for
splitting, and reports omitted blank lines. Commas, semicolons, and tabs within a
line are literal text. **Remove list markers** is off by default; when enabled,
it removes at most one leading `-`, `*`, `•`, or numeric marker such as `1.` or
`1)` followed by whitespace, allowing indentation.

Without an imported title, the filename minus its extension becomes the title;
pasted lists use `misorter`. The first line is an item, not a guessed title.
Titles remain editable and are never silently shortened.

TXT export contains **items only; title not included**, separated by LF with a
final newline. TXT export is disabled if an item contains CR/LF because that would
split one item into several. Choose JSON or CSV for multiline items.

## Limits and existing lists

| Constraint                                    | Limit                                       |
| --------------------------------------------- | ------------------------------------------- |
| Raw file or pasted input                      | 1 MiB (1,048,576 UTF-8 bytes)               |
| Imported/exported draft                       | 1–1,000 items                               |
| New list creation / Start                     | 2–1,000 items                               |
| Title                                         | Nonblank, at most 255 Unicode code points   |
| Each item                                     | Nonblank, at most 2,000 Unicode code points |
| Canonical JSON, including formatting overhead | 1 MiB                                       |
| Each serialized download                      | 1 MiB                                       |

Titles and items cannot contain NUL characters. Unicode code points and UTF-8 bytes
are different measures; non-ASCII text can reach the byte limit first. Whitespace
is preserved, but whitespace-only titles/items are invalid. Limits apply after
preview edits and to the final combined draft when appending. Content is never
silently truncated or deduplicated.

CSV can exceed the download limit because it repeats titles and adds quoting or
escaping; choose JSON if offered. One-item drafts can be imported and exported,
but need another item before Start.

These creation rules also apply to manually entered lists and direct API requests.
Title updates use the same title rules. Existing legacy lists remain readable and
can start sorting unchanged. Edited/new lists must meet the new creation limits;
exporting an incompatible legacy list reports the affected fields so you can return
to editing and correct them.
