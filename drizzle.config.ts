import { defineConfig } from "drizzle-kit";

// Migrations are generated here and applied with Wrangler
// (`bun run db:migrate:local` / `db:migrate:remote`), which reads the flat
// copies in ./migrations. drizzle-kit only needs D1 credentials for
// `db:studio`, which talks to the remote database over the D1 HTTP API.
export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  driver: "d1-http",
  dbCredentials: {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
    databaseId: process.env.CLOUDFLARE_DATABASE_ID!,
    token: process.env.CLOUDFLARE_D1_TOKEN!,
  },
});
