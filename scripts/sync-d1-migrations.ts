/**
 * drizzle-kit writes each migration to `drizzle/<name>/migration.sql`, but
 * `wrangler d1 migrations apply` only reads flat `.sql` files. Copy each one
 * to `migrations/<name>.sql`; the timestamp prefixes keep Wrangler's
 * alphabetical order equal to generation order.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const sourceDir = "drizzle";
const targetDir = "migrations";

mkdirSync(targetDir, { recursive: true });

for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;

  const source = join(sourceDir, entry.name, "migration.sql");
  const target = join(targetDir, `${entry.name}.sql`);
  if (!existsSync(source) || existsSync(target)) continue;

  copyFileSync(source, target);
  console.log(`Added ${target}`);
}
