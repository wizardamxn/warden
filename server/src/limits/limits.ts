import type { Queryable } from "../core/database.js";
import { KnownError } from "../core/known-error.js";

/** How many new lectures a student may add each day. */
export const dailyLimit = 3;

// Any fixed number, so two new jobs check the total cap in turn.
const totalLockId = 8_100_418;

// Midnight in India, where the students are, so "today" ends at their midnight
// rather than the server's.
const startOfToday = "(date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')";

/**
 * Counts the lectures a student added to their library today. A lecture added
 * again keeps its first time, and Try again adds nothing, so neither counts.
 */
export async function notesToday(db: Queryable, userId: number): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    `SELECT count(*) FROM library WHERE user_id = $1 AND added_at >= ${startOfToday}`,
    [userId],
  );
  return rows[0].count;
}

/**
 * Refuses one more new lecture once a student has added their daily limit. The
 * caller holds the student's row locked until it has added the lecture, so two
 * quick requests at 2 of 3 can't both pass.
 */
export async function checkDaily(tx: Queryable, userId: number): Promise<void> {
  if ((await notesToday(tx, userId)) >= dailyLimit) throw new KnownError("daily-limit", "the student's daily limit is reached");
}

/**
 * Refuses a new job once totalCap jobs were made today, counting every student.
 * A job that already exists costs nothing more, so it passes. 0 means no cap. The
 * lock is held until the caller's transaction ends, so two new jobs at the cap's
 * last place can't both pass.
 */
export async function checkTotal(tx: Queryable, totalCap: number, videoId: string, template: string): Promise<void> {
  if (totalCap <= 0) return;
  await tx.query("SELECT pg_advisory_xact_lock($1)", [totalLockId]);
  const { rows } = await tx.query<{ exists: boolean; count: number }>(
    `SELECT EXISTS (SELECT 1 FROM jobs WHERE video_id = $1 AND template = $2) AS exists,
       (SELECT count(*) FROM jobs WHERE created_at >= ${startOfToday}) AS count`,
    [videoId, template],
  );
  if (!rows[0].exists && rows[0].count >= totalCap) throw new KnownError("total-cap", "the total daily cap is reached");
}
