/**
 * Post-cutover check (and optional sweep) for what an older Worker version
 * can leave behind while a deploy rolls out. Migrations run before
 * `wrangler deploy`, and the previous version keeps serving until the new one
 * has taken over, so after the one-time cleanup migration it can still:
 *
 * - delete a list without its Item and Visit rows (orphans), and
 * - delete a list without dropping the KV keys only newer versions write
 *   (`list:v1:<label>`, `featured:v2:candidates`), which then serve the
 *   deleted list until they expire.
 *
 * Read-only by default: prints what it finds. `--sweep` removes it, and is
 * idempotent, so it can be run again after any later rollout. The orphan
 * sweep runs the cleanup migration itself (ORPHAN_SWEEP_FILE) again.
 *
 *   bun scripts/post-cutover-check.ts             # local D1 and KV (.wrangler)
 *   bun scripts/post-cutover-check.ts --sweep     # ...and clean them up
 *   bun scripts/post-cutover-check.ts --remote    # production (see DEPLOYMENT.md)
 *   bun scripts/post-cutover-check.ts --env dev --remote
 *
 * Needs a Wrangler login with D1 and KV access for --remote.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LIST_KEY_PREFIX = "list:v1:";
const FEATURED_KEYS = ["featured:v2:candidates", "featured:candidates"];
// Every label ever issued (src/backend/router/listing.ts, ListLabelSchema).
const LABEL = /^[0-9A-Za-z]{16}$/;
// Labels checked per D1 query (D1 binds at most 100 parameters; these are
// inlined, but the statement stays small).
const LABELS_PER_QUERY = 90;

export const ORPHAN_COUNT_SQL = `SELECT
  (SELECT count(*) FROM Item WHERE NOT EXISTS (SELECT 1 FROM Listing WHERE Listing.label = Item.listingLabel)) AS items,
  (SELECT count(*) FROM Visit WHERE NOT EXISTS (SELECT 1 FROM Listing WHERE Listing.label = Visit.listingLabel)) AS visits`;

export const ORPHAN_SWEEP_FILE = join(
  import.meta.dir,
  "../migrations/20261210004904_drop_orphan_rows.sql"
);

/** The list label a KV key caches, in either key format, or null. */
export const labelOfListKey = (key: string): string | null => {
  const label = key.startsWith(LIST_KEY_PREFIX)
    ? key.slice(LIST_KEY_PREFIX.length)
    : key;
  return LABEL.test(label) ? label : null;
};

/** A query for which of `labels` (all validated) exist. */
export const existingLabelsSql = (labels: string[]) => {
  if (!labels.every((label) => LABEL.test(label)))
    throw new Error("Refusing to query a key that is not a list label");
  return `SELECT label FROM Listing WHERE label IN (${labels
    .map((label) => `'${label}'`)
    .join(",")})`;
};

/** List cache keys (both formats) whose list no longer exists. */
export const staleListKeys = (keys: string[], existing: Set<string>) =>
  keys.filter((key) => {
    const label = labelOfListKey(key);
    return label !== null && !existing.has(label);
  });

type Target = { remote: boolean; env?: string };

function wrangler(target: Target, args: string[]) {
  const result = spawnSync(
    "bunx",
    [
      "wrangler",
      ...args,
      target.remote ? "--remote" : "--local",
      ...(target.env !== undefined ? [`--env=${target.env}`] : []),
    ],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }
  );
  if (result.status !== 0) {
    throw new Error(
      `wrangler ${args[0]} ${args[1]} failed:\n${result.stderr || result.stdout}`
    );
  }
  return result.stdout;
}

/** Wrangler prints logs around --json output; take the JSON array. */
const parseJsonArray = (output: string): unknown[] => {
  const start = output.indexOf("[");
  const end = output.lastIndexOf("]");
  if (start < 0 || end < start) throw new Error(`No JSON in: ${output}`);
  return JSON.parse(output.slice(start, end + 1)) as unknown[];
};

function d1(target: Target, sql: string | { file: string }) {
  const source =
    typeof sql === "string" ? ["--command", sql] : ["--file", sql.file];
  const out = parseJsonArray(
    wrangler(target, ["d1", "execute", "DB", "--json", ...source])
  ) as { results: Record<string, unknown>[] }[];
  return out.flatMap(({ results }) => results);
}

function kvKeys(target: Target, prefix?: string) {
  const keys = parseJsonArray(
    wrangler(target, [
      "kv",
      "key",
      "list",
      "--binding=CACHE",
      ...(prefix ? [`--prefix=${prefix}`] : []),
    ])
  ) as { name: string }[];
  return keys.map(({ name }) => name);
}

function kvDelete(target: Target, keys: string[]) {
  if (keys.length === 0) return;
  const dir = mkdtempSync(join(tmpdir(), "post-cutover-"));
  try {
    const file = join(dir, "keys.json");
    writeFileSync(file, JSON.stringify(keys));
    wrangler(target, [
      "kv",
      "bulk",
      "delete",
      file,
      "--binding=CACHE",
      "--force",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main(argv: string[]) {
  const sweep = argv.includes("--sweep");
  const envIndex = argv.indexOf("--env");
  const target: Target = {
    remote: argv.includes("--remote"),
    env: envIndex >= 0 ? argv[envIndex + 1] : undefined,
  };
  const where = target.remote
    ? `remote${target.env ? ` (env ${target.env})` : " (production)"}`
    : "local";
  console.log(`Checking ${where} D1 and KV${sweep ? ", sweeping" : ""}…`);

  const [orphans] = d1(target, ORPHAN_COUNT_SQL) as {
    items: number;
    visits: number;
  }[];
  console.log(
    `Orphaned rows: ${orphans.items} Item, ${orphans.visits} Visit (lists already deleted)`
  );

  // Both key formats: bare labels are what versions before the namespace
  // wrote, and the full listing can't be narrowed by prefix for them.
  const listKeys = kvKeys(target).filter((key) => labelOfListKey(key));
  const labels = [...new Set(listKeys.map((key) => labelOfListKey(key)!))];
  const existing = new Set<string>();
  for (let i = 0; i < labels.length; i += LABELS_PER_QUERY) {
    const rows = d1(
      target,
      existingLabelsSql(labels.slice(i, i + LABELS_PER_QUERY))
    ) as { label: string }[];
    for (const { label } of rows) existing.add(label);
  }
  const stale = staleListKeys(listKeys, existing);
  console.log(
    `Cached lists: ${listKeys.length} keys, ${stale.length} for deleted lists${
      stale.length ? `:\n  ${stale.join("\n  ")}` : ""
    }`
  );

  if (!sweep) {
    if (orphans.items + orphans.visits + stale.length > 0)
      console.log("Run again with --sweep to remove them.");
    return;
  }

  if (orphans.items + orphans.visits > 0)
    d1(target, { file: ORPHAN_SWEEP_FILE });
  // The featured pool may name a list deleted by the older version; the next
  // request (or the cron) re-ranks it from the primary.
  kvDelete(target, [...stale, ...FEATURED_KEYS]);
  console.log(
    `Removed ${orphans.items} Item and ${orphans.visits} Visit rows, ${stale.length} list keys, and the featured pool.`
  );
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
