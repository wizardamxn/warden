import pg from "pg";

import { messageOf } from "./known-error.js";
import { log } from "./log.js";

export type Database = pg.Pool;

/** A database or a transaction. */
export type Queryable = pg.Pool | pg.PoolClient;

// Postgres's bigint, which counts and IDs come back as. Ours stay far below
// 2^53, so they're plain numbers and not pg's usual text.
const bigintType = 20;
const types: pg.CustomTypesConfig = {
  getTypeParser: ((id: number, format?: "text" | "binary"): unknown =>
    id === bigintType ? Number : pg.types.getTypeParser(id, format)) as typeof pg.types.getTypeParser,
};

/** Connects to Postgres and checks the connection works. TLS comes from the URL itself, such as ?sslmode=require for Supabase. */
export async function openDatabase(url: string, options: pg.PoolConfig = {}): Promise<Database> {
  const db = new pg.Pool({
    connectionString: connectionString(url),
    connectionTimeoutMillis: 10_000,
    // A database that stopped answering must not hang a request or a shutdown.
    query_timeout: 10_000,
    types,
    ...options,
  });
  // Without a listener, losing an idle connection would stop the whole program.
  db.on("error", (error) => log.warn("lost an idle database connection", { reason: error }));
  try {
    await db.query("SELECT 1");
  } catch (error) {
    await db.end();
    // pg names the host and user here, never the password.
    throw new Error(`connect to the database: ${messageOf(error)}`, { cause: error });
  }
  return db;
}

/** Checks the URL, and makes sslmode mean what it means to Postgres's own tools. */
export function connectionString(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // The original error isn't kept: the URL holds the database password.
    throw new Error("DATABASE_URL is not a valid Postgres URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL is not a valid Postgres URL");
  }
  // On its own, pg reads sslmode=require as verify-full, which refuses Supabase's certificate.
  if (parsed.searchParams.has("sslmode") && !parsed.searchParams.has("uselibpqcompat")) {
    parsed.searchParams.set("uselibpqcompat", "true");
  }
  return parsed.toString();
}

/** Runs fn in one transaction: everything it did is saved, or nothing is. */
export async function inTransaction<T>(db: Database, fn: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  let broken: Error | undefined;
  try {
    await tx.query("BEGIN");
    const result = await fn(tx);
    await tx.query("COMMIT");
    return result;
  } catch (error) {
    await tx.query("ROLLBACK").catch((rollback: Error) => {
      broken = rollback;
    });
    throw error;
  } finally {
    // A connection that couldn't roll back is closed instead of reused.
    tx.release(broken);
  }
}
