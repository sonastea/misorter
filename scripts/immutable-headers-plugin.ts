import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/** Cloudflare's limit on `_headers` rules. */
const MAX_RULES = 100;

const immutable = "public, max-age=31536000, immutable";

/**
 * How Wrangler's `_headers` parser (workers-shared parseHeaders) tells a rule
 * from a header line: after trimming, a line that starts with `/` or a URL
 * scheme. Blank lines and `#` comments are skipped.
 */
const LINE_IS_PROBABLY_A_PATH = /^([^\s]+:\/\/|^\/)/;

/** The number of rules Wrangler reads from `_headers` text. */
export const countHeaderRules = (headers: string) =>
  headers
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("#") &&
        LINE_IS_PROBABLY_A_PATH.test(line)
    ).length;

// One path segment of a fingerprinted file: nothing `_headers` treats as
// syntax (`*` splats, `:name` placeholders, whitespace, `#`, `?`, `%`), and
// not `.` or `..`.
const SAFE_SEGMENT = /^(?!\.\.?$)[A-Za-z0-9._-]+$/;

/**
 * The `/assets/...` path for an emitted file name, or an error: a rule must
 * name exactly that one file.
 */
export const assetRulePath = (fileName: string) => {
  const segments = fileName.split("/");
  if (segments[0] !== "assets" || segments.length < 2)
    throw new Error(`Not an assets/ file: ${fileName}`);
  if (!segments.every((segment) => SAFE_SEGMENT.test(segment)))
    throw new Error(
      `Refusing to write a _headers rule for an unsafe file name: ${fileName}`
    );
  return `/${fileName}`;
};

/**
 * Appends a long-lived Cache-Control rule to `_headers` for each file this
 * build emitted into `assets/` (every name there carries a content hash),
 * taken from the bundle itself rather than whatever the output directory
 * holds, so files left over from an earlier build never get a rule.
 *
 * Rules name the files exactly, never `/assets/*`: with single-page-
 * application handling, a browser navigation to a missing `/assets/…` URL is
 * answered with index.html, and a wildcard rule would make that HTML
 * immutable for a year. Missing chunks fetched by scripts reach the Worker,
 * whose 404 never receives `_headers` rules.
 */
export function immutableAssetHeaders(): Plugin {
  let publicDir = "";
  let emitted: { dir: string; files: string[] } | undefined;
  return {
    name: "immutable-asset-headers",
    apply: "build",
    configResolved(config) {
      publicDir = config.publicDir;
    },
    writeBundle(options, bundle) {
      // `dir` is the resolved output directory (absolute, whatever --outDir).
      if (!options.dir) throw new Error("Build output has no directory");
      emitted = {
        dir: options.dir,
        files: Object.keys(bundle)
          .filter((file) => file.startsWith("assets/"))
          .sort(),
      };
    },
    // After Vite has copied public/ (including its _headers) into the output.
    closeBundle() {
      if (!emitted) return; // The build failed before writing anything.
      const { dir, files } = emitted;
      emitted = undefined;
      const base = readFileSync(join(publicDir, "_headers"), "utf8");
      const paths = files.map(assetRulePath);
      const rules = countHeaderRules(base) + paths.length;
      if (rules > MAX_RULES) {
        throw new Error(
          `_headers would have ${rules} rules (Cloudflare allows ${MAX_RULES}). ` +
            "Reduce the number of emitted assets (for example fewer code-split chunks)."
        );
      }
      writeFileSync(
        join(dir, "_headers"),
        `${base.trimEnd()}\n\n# Fingerprinted build output (scripts/immutable-headers-plugin.ts).\n${paths
          .map((path) => `${path}\n  Cache-Control: ${immutable}\n`)
          .join("")}`
      );
    },
  };
}
