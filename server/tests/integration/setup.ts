import { after } from "node:test";

import type { NestExpressApplication } from "@nestjs/platform-express";
import type { AddressInfo } from "node:net";
import pg from "pg";

import { createApi } from "../../src/api/api.module.js";
import { openDatabase, type Database } from "../../src/core/database.js";
import { setupLog } from "../../src/core/log.js";
import { applyMigrations } from "../../src/core/migrations.js";
import type { Settings } from "../../src/core/settings.js";
import { randomText } from "../../src/core/text.js";
import { Queue } from "../../src/jobs/queue.service.js";
import { Runner } from "../../src/jobs/runner.service.js";
import type { JobView } from "../../src/jobs/view.js";
import type { Gemini } from "../../src/pipeline/llm/gemini.js";
import { never, testSettings } from "../helpers.js";

// The Postgres from deploy/compose.yaml. TEST_DATABASE_URL points somewhere else.
// DATABASE_URL is never used, so tests can't reach a real database.
const url = process.env.TEST_DATABASE_URL || "postgres://warden:warden@127.0.0.1:55432/warden";

// Expected failures are part of these tests, so only lines about real trouble are wanted.
setupLog(process.env.TEST_LOG ? "debug" : "error");

const problem = await (async () => {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.end();
    return "";
  } catch (error) {
    return String(error);
  }
})();

/** Skips a file's tests, saying why, when there's no Postgres to run them on. */
export const needsPostgres = {
  skip: problem !== "" && `needs a real Postgres. Start the local one with: docker compose -f deploy/compose.yaml up -d --wait. Connecting said: ${problem}`,
};

const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

/** A new, empty schema on a real Postgres, dropped afterwards. */
export async function testDatabase(): Promise<Database> {
  const schema = `test_${randomText().toLowerCase()}`;
  const db = await openDatabase(url, { options: `-c search_path=${schema}` });
  await db.query(`CREATE SCHEMA ${schema}`);
  cleanups.push(async () => {
    await db.query(`DROP SCHEMA ${schema} CASCADE`);
    await db.end();
  });
  return db;
}

/** A queue on its own new schema, with the migrations applied. */
export async function testQueue(): Promise<Queue> {
  const db = await testDatabase();
  await applyMigrations(db);
  return new Queue(db);
}

/** Adds a NEET job with its captions already saved, so tests never run yt-dlp. */
export async function seedVideo(queue: Queue, videoId: string): Promise<void> {
  await queue.enqueue(videoId, "neet");
  await seedCaptions(queue, videoId);
}

/** Saves the captions of every job a video has, as if downloaded. */
export async function seedCaptions(queue: Queue, videoId: string): Promise<void> {
  const transcript = {
    Video: { ID: videoId, Title: "Immunity", Channel: "Test", DurationSeconds: 100, Source: "auto-captions" },
    Lines: [{ StartSeconds: 0, Text: "immunity" }],
  };
  await queue.db.query(
    `UPDATE job_steps SET status = 'done', result = $2 FROM jobs j WHERE job_steps.job_id = j.id AND j.video_id = $1 AND name = 'captions'`,
    [videoId, JSON.stringify(transcript)],
  );
}

export async function stepOf(queue: Queue, videoId: string, name: string) {
  const { rows } = await queue.db.query<{ status: string; attempts: number; has_result: boolean; error: string; input_tokens: number }>(
    `SELECT s.status, s.attempts, s.result IS NOT NULL AS has_result, s.error, s.input_tokens
     FROM job_steps s JOIN jobs j ON j.id = s.job_id WHERE j.video_id = $1 AND s.name = $2`,
    [videoId, name],
  );
  return rows[0];
}

/** Runs one waiting job. False if there was none. */
export function runNext(queue: Queue, gemini: Gemini, signal = never): Promise<boolean> {
  return new Runner(queue, { gemini, cookiesFile: "" }).runNext(signal);
}

/** Runs the API on a test's own schema, and returns its address. */
export async function startApi(queue: Queue, settings: Partial<Settings> = {}): Promise<string> {
  const app: NestExpressApplication = await createApi({ ...testSettings, ...settings }, queue.db);
  await app.listen(0, "127.0.0.1");
  cleanups.push(async () => {
    app.getHttpServer().closeAllConnections();
    await app.close();
  });
  return `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
}

export const password = "long enough password";

export interface UserFields {
  id: number;
  email: string;
  template: string;
  notes_today: number;
  daily_limit: number;
}

/** What any route may answer with. */
export type Answer = JobView & { error: string; user: UserFields; notes: Record<string, unknown>[]; cards: Record<string, unknown>[] };

/** One student's browser: it keeps their session cookie. */
export class Browser {
  cookie = "";
  /** Sent as CF-Connecting-IP, as the tunnel would. */
  ip = "";
  /** The last answer's Set-Cookie header, and its body as sent. */
  setCookie = "";
  text = "";

  constructor(private readonly api: string) {}

  /** Makes a new student and logs them in. */
  static async signUp(api: string, email: string, template = "neet"): Promise<Browser> {
    const browser = new Browser(api);
    const { code } = await browser.send("POST", "/v1/auth/signup", { email, password, template });
    if (code !== 201) throw new Error(`signup: ${code} ${browser.text}`);
    return browser;
  }

  async send(method: string, path: string, body?: unknown): Promise<{ code: number; body: Answer }> {
    const response = await fetch(this.api + path, {
      method,
      headers: { ...(this.cookie && { Cookie: `warden_session=${this.cookie}` }), ...(this.ip && { "CF-Connecting-IP": this.ip }) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    this.setCookie = response.headers.get("Set-Cookie") ?? "";
    const set = /^warden_session=([^;]*)/.exec(this.setCookie);
    if (set) this.cookie = set[1];
    this.text = await response.text();
    return { code: response.status, body: (this.text === "" ? {} : JSON.parse(this.text)) as Answer };
  }

  /** Pastes a lecture's link. */
  add(videoId: string) {
    return this.send("POST", "/v1/notes", { url: `https://www.youtube.com/watch?v=${videoId}` });
  }

  async me(): Promise<UserFields> {
    return (await this.send("GET", "/v1/me")).body.user;
  }
}

export const video = (i: number) => `video${String(i).padStart(6, "0")}`;
