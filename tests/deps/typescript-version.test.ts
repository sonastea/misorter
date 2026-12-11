import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// typescript-eslint pins the TypeScript versions it supports with a peer range
// (`>=4.8.4 <6.1.0` when TS 7 shipped). Bun installs past a peer range without
// failing, so these tests turn a mismatch into a CI failure.
const root = join(import.meta.dirname, "../..");
const readJson = (path: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(root, path), "utf8"));

const typescriptVersion = String(
  readJson("node_modules/typescript/package.json").version
);
const peerRange = String(
  (
    readJson("node_modules/typescript-eslint/package.json")
      .peerDependencies as Record<string, string>
  ).typescript
);

describe("typescript stays within typescript-eslint's supported range", () => {
  test(`typescript ${typescriptVersion} satisfies ${peerRange}`, () => {
    expect(Bun.semver.satisfies(typescriptVersion, peerRange)).toBe(true);
  });

  // Tripwire: fails on the Renovate PR that bumps typescript-eslint to a
  // release supporting TS 7. When it does, remove the `typescript`
  // `allowedVersions: "<7"` rule in .github/renovate.json5 and delete this
  // test. TS 7 then shows up on the Dependency Dashboard for approval.
  test("typescript-eslint does not support TS 7 yet", () => {
    expect(Bun.semver.satisfies("7.0.0", peerRange)).toBe(false);
  });
});
