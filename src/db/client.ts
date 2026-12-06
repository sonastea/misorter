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

/**
 * A client for public reads that may be served by the nearest D1 read replica
 * (Sessions API) instead of the primary, which lives in one region. Within the
 * returned client, reads are sequentially consistent; across clients they may
 * lag the primary briefly. Without read replication enabled on the database,
 * this behaves exactly like `getDb()`.
 *
 * Create one per request (sessions must not be shared across requests) and
 * keep writes, admin views and anything that must read its own writes on
 * `getDb()`.
 */
export const getReadDb = (): DbClient =>
  drizzle(getBinding("DB").withSession("first-unconstrained"), {
    relations: schema.relations,
  });
