import { Inject, Injectable } from "@nestjs/common";

import { DATABASE } from "../core/core.module.js";
import { inTransaction, type Database, type Queryable } from "../core/database.js";
import { KnownError } from "../core/known-error.js";
import { randomText } from "../core/text.js";
import type { Note, TemplateName } from "../notes/note.js";
import type { Transcript } from "../pipeline/captions/transcript.js";
import { templateFor } from "../pipeline/llm/template.js";
import { stepList } from "../pipeline/steps.js";
import { Job } from "./job.js";
import { buildView, type JobView, type StepRow } from "./view.js";

// A step that keeps killing its worker stops here instead of spending AI calls forever.
const maxAttempts = 3;
// With no worker to pick it up, a job ends after this many stuckAfters, because
// the website polls until a job ends. Try again gives it a new start.
const giveUpAfter = 3;

/**
 * The job list in Postgres. The API adds jobs and reads them, the worker claims
 * them. The two programs meet only here.
 */
@Injectable()
export class Queue {
  /** A job with no sign of life for this long goes back to free. */
  stuckAfterMs = 10 * 60 * 1000;

  constructor(@Inject(DATABASE) readonly db: Database) {}

  /**
   * Makes sure a video has a job under a template and returns it. A step already
   * saved with today's prompt is left alone, so a repeat request adds no work and
   * no AI calls.
   */
  async enqueue(videoId: string, template: string): Promise<JobView> {
    await inTransaction(this.db, (tx) => this.enqueueIn(tx, videoId, template));
    return this.get(videoId, template);
  }

  /**
   * enqueue inside the caller's transaction.
   * shortcut: a new prompt version overwrites the old result, keep old rows if we ever want to compare versions.
   */
  async enqueueIn(tx: Queryable, videoId: string, template: string): Promise<void> {
    const steps = stepList(templateFor(template));
    await tx.query(`INSERT INTO jobs (video_id, template) VALUES ($1, $2) ON CONFLICT (video_id, template) DO NOTHING`, [videoId, template]);
    const added = await tx.query(
      `INSERT INTO job_steps (job_id, name, prompt_version)
       SELECT j.id, s.name, s.version
       FROM jobs j, unnest($3::text[], $4::text[]) AS s (name, version)
       WHERE j.video_id = $1 AND j.template = $2
       ON CONFLICT (job_id, name) DO UPDATE SET
         prompt_version = EXCLUDED.prompt_version,
         status = 'pending', result = NULL, error = '', started_at = NULL, finished_at = NULL
       WHERE job_steps.prompt_version <> EXCLUDED.prompt_version`,
      [videoId, template, steps.map((step) => step.name), steps.map((step) => step.version)],
    );
    if (added.rowCount !== 0) await this.touch(tx, videoId, template);
  }

  /** Frees a job's failed steps and nothing else. */
  async retry(videoId: string, template: string): Promise<JobView> {
    await inTransaction(this.db, async (tx) => {
      const freed = await tx.query(
        `UPDATE job_steps s SET status = 'pending', error = '', finished_at = NULL
         FROM jobs j
         WHERE s.job_id = j.id AND j.video_id = $1 AND j.template = $2 AND s.status = 'failed'`,
        [videoId, template],
      );
      if (freed.rowCount !== 0) await this.touch(tx, videoId, template);
    });
    return this.get(videoId, template);
  }

  private async touch(tx: Queryable, videoId: string, template: string): Promise<void> {
    await tx.query(`UPDATE jobs SET active_at = now() WHERE video_id = $1 AND template = $2`, [videoId, template]);
  }

  /**
   * Reads a job, with as much of the note as is ready. The website keeps asking
   * until a job ends, so this is also what ends a job with no worker left: the
   * rule can't depend on a worker that may never come.
   */
  async get(videoId: string, template: string): Promise<JobView> {
    const job = await this.read(videoId, template);
    if (!job.stalled) return job.view;
    await this.settle(job.id);
    return (await this.read(videoId, template)).view;
  }

  // Loads a job. stalled says nobody holds it and it needs settling.
  private async read(videoId: string, template: string): Promise<{ id: number; view: JobView; stalled: boolean }> {
    const jobs = await this.db.query<{ id: number; held: boolean; idle: boolean }>(
      `SELECT id, COALESCE(locked_until > now(), false) AS held, active_at < now() - make_interval(secs => $3) AS idle
       FROM jobs WHERE video_id = $1 AND template = $2`,
      [videoId, template, this.giveUpSeconds()],
    );
    if (jobs.rows.length === 0) throw new KnownError("not-found", "no job for this video");
    const { id, held, idle } = jobs.rows[0];

    const steps = await this.db.query<StepRow>(
      `SELECT name, status, error, CASE WHEN name = 'captions' THEN NULL ELSE result END AS result
       FROM job_steps WHERE job_id = $1`,
      [id],
    );
    const stalled = !held && steps.rows.some((step) => step.status === "running" || (step.status === "pending" && idle));
    return { id, view: buildView(videoId, template, held, steps.rows), stalled };
  }

  private giveUpSeconds(): number {
    return (this.stuckAfterMs * giveUpAfter) / 1000;
  }

  // Moves a job no worker holds: stuck steps go back to free or stop at their
  // last attempt, and a job idle for too long ends. A worker claiming the job at
  // this moment wins, and this does nothing.
  private async settle(jobId: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const { rows } = await tx.query<{ idle: boolean }>(
        `SELECT active_at < now() - make_interval(secs => $2) AS idle FROM jobs
         WHERE id = $1 AND (locked_until IS NULL OR locked_until < now())
         FOR UPDATE SKIP LOCKED`,
        [jobId, this.giveUpSeconds()],
      );
      if (rows.length === 0) return;
      if (!rows[0].idle) {
        await takeBack(tx, jobId);
        return;
      }
      await tx.query(
        `UPDATE job_steps SET status = 'failed', error = $2, finished_at = now()
         WHERE job_id = $1 AND status IN ('pending', 'running')`,
        [jobId, "We couldn't get to this lecture in time. Please try again."],
      );
    });
  }

  /**
   * Takes the next job with work to do, if there is one. SKIP LOCKED lets workers
   * pass each other instead of waiting or sharing. takenBack names the steps a
   * stopped worker had left running.
   */
  async claim(): Promise<{ job: Job; takenBack: string[] } | undefined> {
    const owner = randomText();
    return inTransaction(this.db, async (tx) => {
      const { rows } = await tx.query<{ id: number; video_id: string; template: string }>(
        `SELECT j.id, j.video_id, j.template FROM jobs j
         WHERE (j.locked_until IS NULL OR j.locked_until < now())
           AND EXISTS (SELECT 1 FROM job_steps s WHERE s.job_id = j.id AND s.status IN ('pending', 'running'))
         ORDER BY j.id
         LIMIT 1
         FOR UPDATE OF j SKIP LOCKED`,
      );
      if (rows.length === 0) return undefined;
      const { id, video_id, template } = rows[0];
      await tx.query(
        `UPDATE jobs SET locked_by = $2, locked_until = now() + make_interval(secs => $3), active_at = now() WHERE id = $1`,
        [id, owner, this.stuckAfterMs / 1000],
      );
      const takenBack = await takeBack(tx, id);
      return { job: new Job(this.db, id, video_id, template, owner, this.stuckAfterMs), takenBack };
    });
  }

  /**
   * Stores a note made elsewhere, such as the sample lecture's, as a finished job,
   * so it's served like any other. It replaces what that job held.
   * shortcut: the transcript isn't in a note, so the captions step is saved with no lines and a new prompt version can't remake this job, load the note again after one.
   */
  async saveFinished(videoId: string, template: TemplateName, note: Note): Promise<void> {
    const captions: Transcript = {
      Video: { ID: videoId, Title: note.title, Channel: note.channel, DurationSeconds: note.duration_seconds, Source: note.source },
      Lines: [],
    };
    const results = {
      captions,
      notes: { ...note, flashcards: [], quiz: [], failed_steps: [] },
      flashcards: note.flashcards,
      quiz: note.quiz,
    };
    await inTransaction(this.db, async (tx) => {
      await this.enqueueIn(tx, videoId, template);
      for (const step of stepList(templateFor(template))) {
        await tx.query(
          `UPDATE job_steps s SET status = 'done', result = $4::jsonb, prompt_version = $5, error = '', finished_at = now()
           FROM jobs j
           WHERE s.job_id = j.id AND j.video_id = $1 AND j.template = $2 AND s.name = $3`,
          [videoId, template, step.name, JSON.stringify(results[step.name]), step.version],
        );
      }
    });
  }
}

// Frees steps left "running" by a worker that died, unless they've had their last
// attempt. The caller must hold the job's row.
async function takeBack(tx: Queryable, jobId: number): Promise<string[]> {
  const { rows } = await tx.query<{ name: string }>(
    `UPDATE job_steps SET
       status = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'pending' END,
       error = CASE WHEN attempts >= $2 THEN $3 ELSE '' END,
       finished_at = CASE WHEN attempts >= $2 THEN now() END
     WHERE job_id = $1 AND status = 'running'
     RETURNING name`,
    [jobId, maxAttempts, "We couldn't finish this step. Please try again."],
  );
  return rows.map((row) => row.name);
}
