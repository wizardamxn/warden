// The migrate program brings the database up to date. Run it before the API and
// the worker, from server/: npm run migrate
import { openDatabase } from "./core/database.js";
import { applyMigrations } from "./core/migrations.js";
import { runProgram } from "./core/program.js";
import { loadSettings, requireSettings } from "./core/settings.js";

runProgram(async () => {
  const settings = loadSettings(".env");
  requireSettings(settings, "DATABASE_URL");
  // A change to a big table may take longer than any normal query should.
  const db = await openDatabase(settings.databaseUrl, { query_timeout: 0 });
  try {
    const applied = await applyMigrations(db);
    console.log(`${applied.length} migrations applied${applied.map((name) => ` ${name}`).join("")}`);
  } finally {
    await db.end();
  }
});
