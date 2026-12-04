import { drizzle, PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type PostgresDbClient = PostgresJsDatabase<typeof schema.relations>;

/** The subset of the Workers `Hyperdrive` binding this module relies on. */
export type HyperdriveBinding = { connectionString: string };

let hyperdrive: HyperdriveBinding | undefined;

/**
 * Registers the Hyperdrive binding from the Worker `env`. Bindings are fixed for
 * the lifetime of an isolate, so storing it at module scope is safe. Without it
 * (tests, scripts), `DATABASE_URL` is used directly.
 */
export const setHyperdrive = (binding: HyperdriveBinding | undefined) => {
  hyperdrive = binding;
};

const getConnectionString = (): string => {
  if (hyperdrive) {
    return hyperdrive.connectionString;
  }

  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("Neither the HYPERDRIVE binding nor DATABASE_URL is set!");
  }

  return connectionString;
};

const createDb = (): PostgresDbClient => {
  // Hyperdrive keeps pooled connections warm next to the database, so the
  // per-request client only pays a cheap hop to the nearest Hyperdrive node.
  // One connection still pipelines concurrent queries in issue order, and the
  // schema uses no array types, so the extra pg_type lookup on connect is
  // skipped.
  const client = postgres(getConnectionString(), {
    prepare: false,
    max: 1,
    fetch_types: false,
  });

  return drizzle({
    client,
    relations: schema.relations,
  });
};

declare global {
  var database: PostgresDbClient | undefined;
}

export const getDb = (reuse = false): PostgresDbClient => {
  if (!reuse) {
    return createDb();
  }

  if (!globalThis.database) {
    globalThis.database = createDb();
  }

  return globalThis.database;
};
