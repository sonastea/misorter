import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const bucket = "misorter-backups";

function wrangler(...args: string[]) {
  // `d1 export` prints a signed download URL, even on successful exports, so
  // its output is only shown on failure, with URLs removed.
  const quiet = args[0] === "d1";
  try {
    execFileSync("wrangler", [...args, "--remote", "--env="], {
      stdio: quiet ? "pipe" : "inherit",
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    if (!quiet) throw error;
    const { stdout, stderr } = error as { stdout?: Buffer; stderr?: Buffer };
    const output = `${stdout ?? ""}${stderr ?? ""}` || String(error);
    console.error(output.replace(/https?:\/\/\S+/g, "[url removed]"));
    // No `cause`: the original error carries the unredacted output.
    // eslint-disable-next-line preserve-caught-error
    throw new Error("wrangler d1 export failed");
  }
}

// Rate-limit counters are short-lived and their keys hold client IPs, so keep
// their rows (not the table) out of backups. The export escapes newlines, so
// each INSERT is one line. Don't use a multiline regex: `^` also matches after
// U+2028, which user text can contain.
function withoutRateLimitRows(dump: string) {
  return dump
    .split("\n")
    .filter((line) => !line.startsWith('INSERT INTO "RateLimit" '))
    .join("\n");
}

// Optional push monitor, so a backup that stops running raises an alert.
async function heartbeat() {
  const url = process.env.BACKUP_HEARTBEAT_URL;
  if (!url) return;
  try {
    if (new URL(url).protocol !== "https:") throw new Error();
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    const result = (await response.json()) as { ok?: boolean };
    if (response.ok && result?.ok === true) return;
  } catch {
    // Network errors can include the secret URL.
  }
  console.warn("The push monitor did not confirm the backup heartbeat");
}

// Exercise the exported SQL, not just the gzip container. Never put a SQL
// statement (which could include a support message) in a log.
function verify(archive: Buffer) {
  const db = new Database(":memory:");
  try {
    // One transaction, so SQLite doesn't commit after every INSERT.
    db.exec(`BEGIN;\n${gunzipSync(archive).toString("utf8")}\n;COMMIT;`);
    // quick_check skips comparing indexes with their tables, which SQLite has
    // only just built from these rows.
    const checks = db.query("PRAGMA quick_check").values();
    if (checks.length !== 1 || checks[0][0] !== "ok") {
      throw new Error("Integrity check failed");
    }
    const [lists, items] = db
      .query(
        `SELECT (SELECT count(*) FROM Listing), (SELECT count(*) FROM Item),
                (SELECT count(*) FROM Visit), (SELECT count(*) FROM Notice),
                (SELECT count(*) FROM SupportSubmission), (SELECT count(*) FROM ActivityLog),
                (SELECT count(*) FROM RateLimit), (SELECT count(*) FROM d1_migrations)`
      )
      .values()[0];
    if (!lists || !items) throw new Error("Empty production export");
    console.log(`SQLite restore OK: ${lists} lists, ${items} items`);
  } catch {
    throw new Error("Backup failed SQLite restore, integrity or content check");
  } finally {
    db.close();
  }
}

function uploadAndReadBack(key: string, archive: Buffer, dir: string) {
  const path = `${bucket}/${key}`;
  const upload = join(dir, "upload.gz");
  const download = join(dir, "download.gz");
  writeFileSync(upload, archive);
  wrangler("r2", "object", "put", path, "--file", upload, "--force");
  wrangler("r2", "object", "get", path, "--file", download);
  return readFileSync(download);
}

async function backup(prefix: string) {
  const filename = `misorter-${new Date().toISOString().replace(/[:.]/g, "-")}.sql.gz`;
  const key = `${prefix}/${filename}`;
  const dir = mkdtempSync(join(tmpdir(), "misorter-backup-"));
  try {
    const sql = join(dir, "export.sql");
    console.log("Exporting production D1 (misorter)...");
    wrangler(
      "d1",
      "export",
      "misorter",
      "--output",
      sql,
      "--skip-confirmation"
    );
    const archive = gzipSync(withoutRateLimitRows(readFileSync(sql, "utf8")));
    verify(archive);
    if (prefix !== "daily") {
      const local = join(homedir(), "Backups", "misorter");
      mkdirSync(local, { recursive: true, mode: 0o700 });
      const path = join(local, filename);
      writeFileSync(path, archive, { flag: "wx", mode: 0o600 });
      console.log(`Local backup: ${path}`);
    }
    const downloaded = uploadAndReadBack(key, archive, dir);
    if (!downloaded.equals(archive)) throw new Error("R2 backup mismatch");
    console.log(`Verified ${bucket}/${key} (${archive.length} bytes)`);
    // Only the scheduled run counts; a manual backup mustn't hide a missed one.
    if (prefix === "daily") await heartbeat();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const [command = "manual", file, ...extra] = process.argv.slice(2);
if (command === "verify" && file && !extra.length) {
  verify(readFileSync(file));
} else if (["daily", "manual", "migrations"].includes(command) && !file) {
  await backup(command);
} else {
  throw new Error(
    "Usage: bun run db:backup [manual|daily|migrations|verify FILE]"
  );
}
