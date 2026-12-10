import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { immutableAssetHeaders } from "../../scripts/immutable-headers-plugin";

const previewRule = `# Previews
https://:branch.preview.misorter.com/*
  X-Robots-Tag: noindex
`;

function build(files: string[]) {
  const root = mkdtempSync(join(tmpdir(), "headers-"));
  mkdirSync(join(root, "public"));
  mkdirSync(join(root, "dist/assets"), { recursive: true });
  writeFileSync(join(root, "public/_headers"), previewRule);
  for (const file of files) writeFileSync(join(root, "dist/assets", file), "");
  const plugin = immutableAssetHeaders() as unknown as {
    configResolved: (config: object) => void;
    closeBundle: () => void;
  };
  plugin.configResolved({
    root,
    build: { outDir: "dist" },
    publicDir: join(root, "public"),
  });
  plugin.closeBundle();
  return readFileSync(join(root, "dist/_headers"), "utf8");
}

test("each emitted asset, and nothing else, is immutable", () => {
  const headers = build(["index-a1.js", "index-b2.css", "parse.worker-c3.js"]);
  expect(headers.startsWith(previewRule.trimEnd())).toBe(true);
  for (const file of ["index-a1.js", "index-b2.css", "parse.worker-c3.js"]) {
    expect(headers).toContain(
      `/assets/${file}\n  Cache-Control: public, max-age=31536000, immutable\n`
    );
  }
  // No wildcard: the SPA's index.html for a missing /assets URL must revalidate.
  expect(headers).not.toContain("/assets/*");
  expect(headers).not.toMatch(/^\/\*/m);
});

test("the build fails before exceeding Cloudflare's 100 rules", () => {
  const files = Array.from({ length: 100 }, (_, index) => `chunk-${index}.js`);
  expect(() => build(files)).toThrow(/101 rules/);
  expect(() => build(files.slice(1))).not.toThrow();
});
