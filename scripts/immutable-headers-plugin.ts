import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/** Cloudflare's limit on `_headers` rules. */
const MAX_RULES = 100;

const immutable = "public, max-age=31536000, immutable";

/**
 * Appends a long-lived Cache-Control rule to `_headers` for each file Vite
 * emitted into `assets/` (every name there carries a content hash).
 *
 * Rules name the files exactly rather than `/assets/*`: with
 * single-page-application handling, a browser navigation to a missing
 * `/assets/…` URL is answered with index.html, and a wildcard rule would
 * make that HTML immutable for a year. Missing chunks fetched by scripts
 * reach the Worker, whose 404 never receives `_headers` rules.
 */
export function immutableAssetHeaders(): Plugin {
  let root = "";
  let outDir = "";
  let publicDir = "";
  return {
    name: "immutable-asset-headers",
    apply: "build",
    configResolved(config) {
      root = config.root;
      outDir = config.build.outDir;
      publicDir = config.publicDir;
    },
    closeBundle() {
      const dist = join(root, outDir);
      const base = readFileSync(join(publicDir, "_headers"), "utf8");
      const files = readdirSync(join(dist, "assets")).sort();
      // A rule is a line that starts in column one with a path or URL.
      const rules =
        base.split("\n").filter((line) => /^[/h]/.test(line)).length +
        files.length;
      if (rules > MAX_RULES) {
        throw new Error(
          `_headers would have ${rules} rules (Cloudflare allows ${MAX_RULES}). ` +
            "Reduce the number of emitted assets or switch to an /assets/* rule."
        );
      }
      writeFileSync(
        join(dist, "_headers"),
        `${base.trimEnd()}\n\n# Fingerprinted build output (scripts/immutable-headers-plugin.ts).\n${files
          .map((file) => `/assets/${file}\n  Cache-Control: ${immutable}\n`)
          .join("")}`
      );
    },
  };
}
