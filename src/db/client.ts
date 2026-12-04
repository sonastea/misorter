import { drizzle, DrizzleD1Database } from "drizzle-orm/d1";
import { getBinding } from "@/utils/bindings";
import * as schema from "./schema";

export type DbClient = DrizzleD1Database<typeof schema.relations>;

let database: DbClient | undefined;
let databaseBinding: unknown;

/**
 * D1 is reached through a binding rather than a socket, so there is no
 * connection to set up per request: the Drizzle wrapper is cheap and is reused
 * for as long as the isolate keeps the same binding.
 */
export const getDb = (): DbClient => {
  const binding = getBinding("DB");

  if (!database || databaseBinding !== binding) {
    database = drizzle(binding, { relations: schema.relations });
    databaseBinding = binding;
  }

  return database;
};
