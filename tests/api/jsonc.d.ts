// Bun imports JSONC (wrangler.jsonc) as parsed JSON; its shape is checked
// where it is read (scripts/check-access-config.ts).
declare module "*.jsonc" {
  const value: unknown;
  export default value;
}
