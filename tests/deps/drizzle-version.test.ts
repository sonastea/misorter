import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// drizzle 1.0 ships under the `rc` dist-tag while npm's `latest` tag still
// points at the pre-rewrite 0.x line, so `bun update --latest` or automated
// bumps would silently downgrade. Remove once 1.0.0 is tagged `latest`.
const root = join(import.meta.dirname, "../..");
const readJson = (path: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(root, path), "utf8"));

const manifest = readJson("package.json") as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

const packages = {
  "drizzle-orm": manifest.dependencies["drizzle-orm"],
  "drizzle-kit": manifest.devDependencies["drizzle-kit"],
};

describe("drizzle stays on the 1.x line", () => {
  for (const [name, spec] of Object.entries(packages)) {
    test(`${name} is declared as 1.x`, () => {
      expect(spec).toMatch(/^[\^~]?1\./);
    });

    test(`${name} is installed as 1.x`, () => {
      const { version } = readJson(`node_modules/${name}/package.json`);
      expect(String(version)).toMatch(/^1\./);
    });
  }
});
