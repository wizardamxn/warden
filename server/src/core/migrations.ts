import { readdir, readFile } from "node:fs/promises";

import { inTransaction, type Database } from "./database.js";
import { messageOf } from "./known-error.js";

// server/migrations, seen from dist/src/core.
const folder = new URL("../../../migrations/", import.meta.url);

// Any fixed number, so two programs migrating at once take turns.
const lockId = 8_100_417;

/** Runs every numbered SQL file that hasn't run yet, in order, and returns their names. */
export async function applyMigrations(db: Database): Promise<string[]> {
  const names = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();

  return inTransaction(db, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [lockId]);
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = await tx.query<{ name: string }>("SELECT name FROM schema_migrations");
    const waiting = names.filter((name) => !done.rows.some((row) => row.name === name));
    for (const name of waiting) {
      try {
        await tx.query(await readFile(new URL(name, folder), "utf8"));
      } catch (error) {
        throw new Error(`${name}: ${messageOf(error)}`, { cause: error });
      }
      await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    }
    return waiting;
  });
}
