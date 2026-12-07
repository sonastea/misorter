import { expect, test } from "bun:test";
import { accessConfigProblems } from "../../scripts/check-access-config";
import config from "../../wrangler.jsonc";

const team = "https://example.cloudflareaccess.com";
const ok = { ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: "aud-tag" };

test("the repository config never deploys the localhost sign-in", () => {
  // ACCESS_AUD may still be empty here (it blocks the deploy instead); the
  // dev-only sign-in must never be anywhere it could be deployed.
  const problems = accessConfigProblems(config);
  expect(problems.filter((p) => p.includes("ACCESS_DEV_EMAIL"))).toEqual([]);
  expect(problems.filter((p) => p.includes("ACCESS_TEAM_DOMAIN"))).toEqual([]);
});

test("a complete config passes", () => {
  expect(
    accessConfigProblems({
      vars: ok,
      previews: { vars: ok },
      env: { dev: { vars: { ACCESS_DEV_EMAIL: "dev@localhost" } } },
    })
  ).toEqual([]);
});

test("an empty audience or bad team domain blocks the deploy", () => {
  expect(
    accessConfigProblems({
      vars: { ...ok, ACCESS_AUD: " " },
      previews: { vars: { ...ok, ACCESS_TEAM_DOMAIN: "https://evil.example" } },
    })
  ).toEqual([
    "vars.ACCESS_AUD is empty: copy the Access application's Audience (AUD) tag",
    "previews.vars.ACCESS_TEAM_DOMAIN must be https://<team>.cloudflareaccess.com",
  ]);
});

test("the localhost sign-in is rejected outside env.dev", () => {
  const leak = { ...ok, ACCESS_DEV_EMAIL: "dev@localhost" };
  expect(
    accessConfigProblems({
      vars: leak,
      previews: { vars: leak },
      env: { staging: { vars: leak }, dev: { vars: leak } },
    })
  ).toEqual([
    "vars.ACCESS_DEV_EMAIL is only allowed in env.dev",
    "previews.vars.ACCESS_DEV_EMAIL is only allowed in env.dev",
    "env.staging.vars.ACCESS_DEV_EMAIL is only allowed in env.dev",
  ]);
});
