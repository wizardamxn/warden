import { Inject, Injectable } from "@nestjs/common";

import { DATABASE } from "../core/core.module.js";
import { inTransaction, type Database } from "../core/database.js";
import { KnownError } from "../core/known-error.js";
import { checkDaily, checkTotal } from "../limits/limits.js";
import { readFlashcards } from "../notes/note.js";
import { stepNames } from "../pipeline/steps.js";
import { Queue } from "./queue.service.js";
import { overallStatus, type JobStatus, type JobView } from "./view.js";

// How old a lecture must be before its cards come back in Revise.
const reviseAfterHours = 2 * 24;

// A lecture's saved captions, as c. They're missing until the captions step is done.
const libraryJoins = `
  FROM library l
  JOIN jobs j ON j.video_id = l.video_id AND j.template = l.template
  LEFT JOIN job_steps c ON c.job_id = j.id AND c.name = 'captions' AND c.status = 'done'`;

/** One lecture in a student's library. */
export interface Lecture {
  video_id: string;
  title: string;
  channel: string;
  duration_seconds: number;
  template: string;
  added_at: Date;
  status: JobStatus;
}

/** One flashcard in Revise, with the lecture it came from. */
export interface Card {
  video_id: string;
  title: string;
  template: string;
  added_at: Date;
  question: string;
  answer: string;
  start_seconds: number;
}

/**
 * Each student's lectures. Every query here filters by the student's own user_id:
 * one student never sees another's library, notes or cards.
 */
@Injectable()
export class Library {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly queue: Queue,
  ) {}

  /**
   * Puts a lecture in a student's library under a template, makes sure its job
   * exists, and returns the job. A lecture new to the library counts toward the
   * student's daily limit, and a new job toward the total cap. Both are checked in
   * the same transaction that adds them.
   */
  async add(userId: number, videoId: string, template: string, totalCap: number): Promise<JobView> {
    await inTransaction(this.db, async (tx) => {
      // One student's adds take turns, so two quick requests can't both pass at 2 of 3.
      await tx.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);
      const already = await tx.query("SELECT 1 FROM library WHERE user_id = $1 AND video_id = $2 AND template = $3", [userId, videoId, template]);
      if (already.rows.length === 0) {
        await checkDaily(tx, userId);
        await checkTotal(tx, totalCap, videoId, template);
      }
      await this.queue.enqueueIn(tx, videoId, template);
      // Adding it again keeps the first added_at, so Revise and the daily count stay right.
      await tx.query("INSERT INTO library (user_id, video_id, template) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [userId, videoId, template]);
    });
    return this.queue.get(videoId, template);
  }

  /**
   * Says which template a lecture is in a student's library with, the newest if
   * both. A lecture that isn't in their library is "not-found".
   */
  async templateOf(userId: number, videoId: string): Promise<string> {
    const { rows } = await this.db.query<{ template: string }>(
      "SELECT template FROM library WHERE user_id = $1 AND video_id = $2 ORDER BY added_at DESC LIMIT 1",
      [userId, videoId],
    );
    if (rows.length === 0) throw new KnownError("not-found", "this video isn't in the student's library");
    return rows[0].template;
  }

  /**
   * Lists a student's lectures, newest first. A job no worker is left for still
   * shows its last status here, and ends once the lecture is opened.
   * shortcut: reads titles out of each saved transcript, which is large, copy them onto jobs if the library gets slow.
   */
  async list(userId: number): Promise<Lecture[]> {
    const { rows } = await this.db.query<Omit<Lecture, "status"> & { held: boolean; statuses: Record<string, string> }>(
      `SELECT l.video_id,
         COALESCE(c.result->'Video'->>'Title', '') AS title,
         COALESCE(c.result->'Video'->>'Channel', '') AS channel,
         COALESCE((c.result->'Video'->>'DurationSeconds')::int, 0) AS duration_seconds,
         l.template, l.added_at,
         COALESCE(j.locked_until > now(), false) AS held,
         (SELECT jsonb_object_agg(s.name, s.status) FROM job_steps s WHERE s.job_id = j.id) AS statuses
       ${libraryJoins}
       WHERE l.user_id = $1
       ORDER BY l.added_at DESC, l.video_id`,
      [userId],
    );
    return rows.map(({ held, statuses, ...lecture }) => ({
      ...lecture,
      status: overallStatus(stepNames.map((name) => ({ name, status: statuses[name] })), held),
    }));
  }

  /**
   * Lists the flashcards from a student's lectures added more than 2 days ago,
   * oldest lecture first. No algorithm, just the date.
   * shortcut: sends every card at once, page it if libraries grow to thousands of cards.
   */
  async revise(userId: number): Promise<Card[]> {
    const { rows } = await this.db.query<Omit<Card, "question" | "answer" | "start_seconds"> & { cards: unknown }>(
      `SELECT l.video_id, COALESCE(c.result->'Video'->>'Title', '') AS title, l.template, l.added_at, f.result AS cards
       ${libraryJoins}
       JOIN job_steps f ON f.job_id = j.id AND f.name = 'flashcards' AND f.status = 'done'
       WHERE l.user_id = $1 AND l.added_at < now() - make_interval(hours => $2)
       ORDER BY l.added_at, l.video_id`,
      [userId, reviseAfterHours],
    );
    return rows.flatMap(({ cards, ...lecture }) => readFlashcards(cards).map((card) => ({ ...lecture, ...card })));
  }
}
