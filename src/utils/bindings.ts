import type {
  D1Database,
  KVNamespace,
  RateLimit,
} from "@cloudflare/workers-types/index.ts";

/** Cloudflare bindings declared in wrangler.jsonc. */
export interface Env {
  DB?: D1Database;
  CACHE?: KVNamespace;
  LIST_CREATE_LIMIT?: RateLimit;
  LIST_VISIT_LIMIT?: RateLimit;
}

let bindings: Env = {};

/**
 * Registers the Worker `env` so module-level getters can reach bindings.
 * Bindings are fixed for the lifetime of an isolate, so storing them at
 * module scope is safe.
 */
export const setBindings = (env: Env) => {
  bindings = env;
};

export const getBinding = <K extends keyof Env>(
  name: K
): NonNullable<Env[K]> => {
  const binding = bindings[name];
  if (!binding) {
    throw new Error(`Cloudflare binding ${name} is not configured!`);
  }
  return binding;
};
