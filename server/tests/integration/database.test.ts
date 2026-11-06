import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { applyMigrations } from "../../src/core/migrations.js";
import { Queue } from "../../src/jobs/queue.service.js";
import { testId } from "../helpers.js";
import { needsPostgres, testDatabase } from "./setup.js";

describe("migrations", needsPostgres, () => {
  test("run once, even when two programs start together", async () => {
    const db = await testDatabase();
    const applied = await Promise.all([applyMigrations(db), applyMigrations(db)]);
    assert.deepEqual(applied.flat(), ["001_jobs.sql", "002_accounts.sql"]);
    assert.deepEqual(await applyMigrations(db), []);
  });

  test("on a database with jobs from 001", async () => {
    // The database as it was before accounts: 001 applied, one finished job.
    const db = await testDatabase();
    await db.query(readFileSync("migrations/001_jobs.sql", "utf8"));
    await db.query(`
      CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO schema_migrations (name) VALUES ('001_jobs.sql');
      INSERT INTO jobs (video_id) VALUES ('${testId}');
      INSERT INTO job_steps (job_id, name, prompt_version, status, result)
      SELECT id, s.name, s.version, 'done', s.result::jsonb FROM jobs, (VALUES
        ('captions', 'v1', '{"Video":{"ID":"${testId}","Title":"Immunity"},"Lines":[]}'),
        ('notes', 'v4', '{"video_id":"${testId}","title":"Immunity","tldr":"Old note."}'),
        ('flashcards', 'v2', '[]'),
        ('quiz', 'v3', '[]')) AS s (name, version, result);`);
    assert.deepEqual(await applyMigrations(db), ["002_accounts.sql"]);

    // The old job is now the NEET job, and nothing needs remaking.
    const queue = new Queue(db);
    const view = await queue.get(testId, "neet");
    assert.deepEqual([view.status, view.note?.tldr, view.note?.template], ["done", "Old note.", "neet"]);
    assert.equal((await queue.enqueue(testId, "neet")).status, "done");
    assert.equal(await queue.claim(), undefined);

    // The same video can now have a General job beside it, but not a second NEET one.
    assert.equal((await queue.enqueue(testId, "general")).status, "queued");
    const insert = (columns: string, ...values: string[]) =>
      db.query(`INSERT INTO jobs (${columns}) VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")})`, values);
    await assert.rejects(insert("video_id, template", testId, "neet"), /jobs_video_template_key/);
    await assert.rejects(insert("video_id", "video000001"), /null value/, "a job must name its template");
    await assert.rejects(insert("video_id, template", "video000001", "jee"), /check constraint/);

    const { rows } = await db.query<{ count: number }>(
      `SELECT count(*) FROM pg_class WHERE relname IN ('users', 'sessions', 'library') AND relrowsecurity AND relnamespace = current_schema()::regnamespace`,
    );
    assert.equal(rows[0].count, 3, "row level security must be on for the 3 new tables");
  });
});
