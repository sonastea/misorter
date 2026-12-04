/**
 * One-off data move from the Supabase Postgres database to D1.
 *
 *   DATABASE_URL=... bun scripts/export-postgres-to-d1.ts > d1-import.sql
 *   wrangler d1 execute misorter --remote --file=d1-import.sql
 *
 * Apply the D1 migrations first (`bun run db:migrate:remote`). The output only
 * contains INSERTs, keeps the original ids, and converts timestamps to the
 * epoch milliseconds the SQLite schema stores.
 */
import postgres from "postgres";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("ENV var DATABASE_URL is not set!");
}

type Row = Record<string, unknown>;

// Columns listed explicitly so the output matches the D1 schema exactly.
const tables: { name: string; columns: string[] }[] = [
  {
    name: "Listing",
    columns: ["id", "label", "title", "createdAt", "updatedAt"],
  },
  { name: "Item", columns: ["id", "value", "createdAt", "listingLabel"] },
  { name: "Visit", columns: ["id", "createdAt", "listingLabel", "source"] },
  {
    name: "Notice",
    columns: [
      "id",
      "message",
      "type",
      "isActive",
      "expiresAt",
      "createdAt",
      "updatedAt",
    ],
  },
  {
    name: "SupportSubmission",
    columns: ["id", "type", "topic", "message", "email", "createdAt"],
  },
  {
    name: "ActivityLog",
    columns: [
      "id",
      "action",
      "targetLabel",
      "targetCount",
      "details",
      "createdAt",
    ],
  },
];

// D1 rejects statements over 100 KB, so rows are grouped under this budget.
const MAX_STATEMENT_BYTES = 90_000;
const PAGE_SIZE = 5_000;

const literal = (value: unknown): string => {
  if (value === null || value === undefined) return "NULL";
  if (value instanceof Date) return String(value.getTime());
  if (typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replaceAll("'", "''")}'`;
};

const sql = postgres(connectionString, { max: 1, prepare: false });
const write = (line: string) => process.stdout.write(`${line}\n`);

try {
  for (const { name, columns } of tables) {
    const header = `INSERT INTO "${name}" (${columns
      .map((column) => `"${column}"`)
      .join(", ")}) VALUES\n`;
    let pending: string[] = [];
    let pendingBytes = 0;
    let total = 0;

    const flush = () => {
      if (pending.length === 0) return;
      write(`${header}${pending.join(",\n")};`);
      pending = [];
      pendingBytes = 0;
    };

    let lastId = 0;
    for (;;) {
      const rows = await sql<Row[]>`
        SELECT ${sql(columns)} FROM ${sql(name)}
        WHERE id > ${lastId} ORDER BY id LIMIT ${PAGE_SIZE}
      `;
      if (rows.length === 0) break;

      for (const row of rows) {
        const tuple = `(${columns.map((column) => literal(row[column])).join(", ")})`;
        const bytes = Buffer.byteLength(tuple) + 2;
        if (pendingBytes + bytes + header.length > MAX_STATEMENT_BYTES) flush();
        pending.push(tuple);
        pendingBytes += bytes;
      }

      total += rows.length;
      lastId = Number(rows[rows.length - 1].id);
    }

    flush();
    console.error(`${name}: ${total} rows`);
  }
} finally {
  await sql.end();
}
