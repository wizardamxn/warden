import type { Database } from "../core/database.js";
import { KnownError } from "../core/known-error.js";
import type { Usage } from "../pipeline/llm/gemini.js";
import { plainError } from "../pipeline/plain-error.js";
import type { Started, Step, Store } from "../pipeline/steps.js";

/**
 * A job one worker holds until it's released or the hold runs out. It's the
 * pipeline's Store for that job. Its saves take no stop signal, so they go
 * through during shutdown: the work they record is already done, and for an AI
 * step, already paid for.
 */
export class Job implements Store {
  /** Proves each running step is still ours. */
  private readonly attempts = new Map<string, number>();

  constructor(
    private readonly db: Database,
    readonly id: number,
    readonly videoId: string,
    readonly template: string,
    /** Proves the hold on the job is still ours. */
    private readonly owner: string,
    private readonly holdMs: number,
  ) {}

  /** Pushes the hold's end further out. False if the job has been taken back from this worker. */
  async renew(): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE jobs SET locked_until = now() + make_interval(secs => $3), active_at = now() WHERE id = $1 AND locked_by = $2`,
      [this.id, this.owner, this.holdMs / 1000],
    );
    return rowCount !== 0;
  }

  /** Lets the job go, so any new work on it can be claimed straight away. */
  async release(): Promise<void> {
    await this.db.query(
      `UPDATE jobs SET locked_by = NULL, locked_until = NULL, active_at = now() WHERE id = $1 AND locked_by = $2`,
      [this.id, this.owner],
    );
  }

  /**
   * Marks a free step as running. A step that isn't free doesn't run: if it's done
   * its result comes back, and if it failed it waits for a retry.
   */
  async start(step: Step): Promise<Started> {
    const started = await this.db.query<{ attempts: number }>(
      `UPDATE job_steps SET status = 'running', attempts = attempts + 1, prompt_version = $3,
         started_at = now(), finished_at = NULL, error = ''
       WHERE job_id = $1 AND name = $2 AND status = 'pending'
       RETURNING attempts`,
      [this.id, step.name, step.version],
    );
    if (started.rows.length > 0) {
      this.attempts.set(step.name, started.rows[0].attempts);
      return { run: true };
    }
    const saved = await this.db.query<{ result: unknown }>(
      `SELECT result FROM job_steps WHERE job_id = $1 AND name = $2 AND status = 'done'`,
      [this.id, step.name],
    );
    return { run: false, saved: saved.rows[0]?.result };
  }

  /**
   * Saves a step's result and its "done" marker in one update, so one can never
   * exist without the other. A worker that lost the step saves nothing.
   */
  async done(step: Step, result: unknown, usage: Usage): Promise<void> {
    const { rowCount } = await this.db.query(
      `UPDATE job_steps SET status = 'done', result = $3::jsonb, error = '', finished_at = now(),
         input_tokens = input_tokens + $4, output_tokens = output_tokens + $5, cost_usd = cost_usd + $6
       WHERE job_id = $1 AND name = $2 AND status = 'running' AND attempts = $7`,
      // As text, because pg would turn a list into a Postgres array instead of JSON.
      [this.id, step.name, JSON.stringify(result), usage.inputTokens, usage.outputTokens, usage.costUsd, this.attempts.get(step.name) ?? 0],
    );
    if (rowCount === 0) throw new KnownError("lost-step", "this step now belongs to another worker");
  }

  /**
   * Records a plain reason for students. A step cut off by shutdown goes back to
   * free instead, because nothing is wrong with it.
   */
  async fail(step: Step, reason: unknown, usage: Usage, stopped: boolean): Promise<void> {
    const [status, message] = stopped ? ["pending", ""] : ["failed", plainError(step.name, reason)];
    await this.db.query(
      `UPDATE job_steps SET status = $3, error = $4,
         finished_at = CASE WHEN $3 = 'failed' THEN now() END,
         input_tokens = input_tokens + $5, output_tokens = output_tokens + $6, cost_usd = cost_usd + $7
       WHERE job_id = $1 AND name = $2 AND status = 'running' AND attempts = $8`,
      [this.id, step.name, status, message, usage.inputTokens, usage.outputTokens, usage.costUsd, this.attempts.get(step.name) ?? 0],
    );
  }
}
