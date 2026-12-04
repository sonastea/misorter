import { drizzle, PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type PostgresDbClient = PostgresJsDatabase<typeof schema.relations>;

const createDb = (): PostgresDbClient => {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("ENV var DATABASE_URL is not set!");
  }

  // Each Worker request builds its own client, so connection setup dominates
  // latency. One connection pipelines concurrent queries in issue order rather
  // than paying for extra handshakes, and the schema uses no array types, so
  // the extra pg_type lookup on connect is skipped.
  const client = postgres(connectionString, {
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
