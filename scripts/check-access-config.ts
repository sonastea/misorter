/**
 * Blocks a deploy whose Cloudflare Access configuration would lock the admin
 * out or open it up. Runs first in `bun run deploy:ci`; the rules are tested
 * in tests/api/access-config.test.ts.
 */
type Vars = Record<string, unknown> | undefined;
type WranglerConfig = {
  vars?: Vars;
  previews?: { vars?: Vars };
  env?: Record<string, { vars?: Vars }>;
};

const TEAM_DOMAIN = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;

export function accessConfigProblems(config: WranglerConfig): string[] {
  const problems: string[] = [];
  const deployed: [string, Vars][] = [
    ["vars", config.vars],
    ["previews.vars", config.previews?.vars],
  ];

  for (const [where, vars] of deployed) {
    const team = vars?.ACCESS_TEAM_DOMAIN;
    if (typeof team !== "string" || !TEAM_DOMAIN.test(team)) {
      problems.push(
        `${where}.ACCESS_TEAM_DOMAIN must be https://<team>.cloudflareaccess.com`
      );
    }
    const aud = vars?.ACCESS_AUD;
    if (typeof aud !== "string" || aud.trim() === "") {
      problems.push(
        `${where}.ACCESS_AUD is empty: copy the Access application's Audience (AUD) tag`
      );
    }
  }

  // The localhost sign-in must only exist in the never-deployed dev env.
  const withDevEmail = [
    ...deployed,
    ...Object.entries(config.env ?? {})
      .filter(([name]) => name !== "dev")
      .map(([name, env]): [string, Vars] => [`env.${name}.vars`, env.vars]),
  ].filter(([, vars]) => vars?.ACCESS_DEV_EMAIL !== undefined);
  for (const [where] of withDevEmail) {
    problems.push(`${where}.ACCESS_DEV_EMAIL is only allowed in env.dev`);
  }

  return problems;
}

if (import.meta.main) {
  const { default: config } = await import("../wrangler.jsonc");
  const problems = accessConfigProblems(config as WranglerConfig);
  if (problems.length > 0) {
    console.error("Cloudflare Access configuration is not deployable:");
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log("Cloudflare Access configuration OK");
}
