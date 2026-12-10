import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assetRulePath,
  countHeaderRules,
  immutableAssetHeaders,
} from "../../scripts/immutable-headers-plugin";

const previewRule = `# Previews
https://:branch.preview.misorter.com/*
  X-Robots-Tag: noindex
`;

/**
 * Runs the plugin as Vite does for a build that emitted `files` into an
 * output directory (absolute, as Vite resolves it) that also holds `stale`
 * files from an earlier build.
 */
function build(
  files: string[],
  { base = previewRule, stale = [] as string[] } = {}
) {
  const root = mkdtempSync(join(tmpdir(), "headers-"));
  const dist = join(root, "out", "dist");
  mkdirSync(join(root, "public"));
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(root, "public/_headers"), base);
  for (const file of [...files, ...stale])
    writeFileSync(join(dist, "assets", file), "");
  const plugin = immutableAssetHeaders() as unknown as {
    configResolved: (config: object) => void;
    writeBundle: (options: { dir: string }, bundle: object) => void;
    closeBundle: () => void;
  };
  plugin.configResolved({ publicDir: join(root, "public") });
  plugin.writeBundle(
    { dir: dist },
    Object.fromEntries(
      [...files.map((file) => `assets/${file}`), "index.html"].map((file) => [
        file,
        { fileName: file },
      ])
    )
  );
  plugin.closeBundle();
  return readFileSync(join(dist, "_headers"), "utf8");
}

test("each emitted asset, and nothing else, is immutable", () => {
  const headers = build(["index-a1.js", "index-b2.css", "parse.worker-c3.js"], {
    stale: ["index-old.js"],
  });
  expect(headers.startsWith(previewRule.trimEnd())).toBe(true);
  for (const file of ["index-a1.js", "index-b2.css", "parse.worker-c3.js"]) {
    expect(headers).toContain(
      `/assets/${file}\n  Cache-Control: public, max-age=31536000, immutable\n`
    );
  }
  // Left over from an earlier build into the same directory: not emitted now.
  expect(headers).not.toContain("index-old.js");
  expect(headers).not.toContain("index.html");
  // No wildcard: the SPA's index.html for a missing /assets URL must revalidate.
  expect(headers).not.toContain("/assets/*");
  expect(headers).not.toMatch(/^\/\*/m);
});

test("the build fails before exceeding Cloudflare's 100 rules", () => {
  const files = Array.from({ length: 100 }, (_, index) => `chunk-${index}.js`);
  expect(() => build(files)).toThrow(/101 rules/);
  expect(() => build(files.slice(1))).not.toThrow();
});

test("base rules are counted the way Wrangler parses them", () => {
  const indented = `${previewRule}
  /indented
    X-Test: 1
# /commented-out
	https://example.com/tabbed
  Link: </a.css>; rel=preload
`;
  expect(countHeaderRules(previewRule)).toBe(1);
  expect(countHeaderRules(indented)).toBe(3);
  const files = Array.from({ length: 97 }, (_, index) => `chunk-${index}.js`);
  expect(() => build(files, { base: indented })).not.toThrow();
  expect(() => build([...files, "one-more.js"], { base: indented })).toThrow(
    /101 rules/
  );
});

test("file names that _headers would read as patterns are refused", () => {
  for (const name of ["a*.js", ":name.js", "a b.js", "a#b.js", "a%2a.js"])
    expect(() => build([name])).toThrow(/unsafe file name/);
  for (const name of ["assets/..", "assets/./a.js", "assets/a//b.js"])
    expect(() => assetRulePath(name)).toThrow(/unsafe file name/);
  expect(() => assetRulePath("other/a.js")).toThrow(/Not an assets/);
  expect(assetRulePath("assets/index-a1.js")).toBe("/assets/index-a1.js");
});
