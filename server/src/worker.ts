// The worker makes notes. It runs until stopped, taking jobs from Postgres. Given
// --url it makes one note by hand instead, keeping its steps in local files.
import "reflect-metadata";

import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { NestFactory } from "@nestjs/core";

import { openDatabase } from "./core/database.js";
import { log, nestLog, setupLog } from "./core/log.js";
import { runProgram, stopSignal } from "./core/program.js";
import { loadSettings, requireSettings, type Settings } from "./core/settings.js";
import { Runner } from "./jobs/runner.service.js";
import { WorkerModule } from "./jobs/worker.module.js";
import { Gemini } from "./pipeline/llm/gemini.js";
import { templateFor } from "./pipeline/llm/template.js";
import { makeOneNote } from "./pipeline/pipeline.js";

const { values: options } = parseArgs({
  options: {
    /** Make one note from this YouTube link, without the database. */
    url: { type: "string" },
    /** With --url, the file to write the note to. */
    out: { type: "string", default: "note.json" },
    /** With --url, the folder that keeps each lecture's finished steps. */
    work: { type: "string", default: ".work" },
    /** With --url, the template to make it with: neet or general. */
    template: { type: "string", default: "neet" },
  },
});

runProgram(async () => {
  const settings = loadSettings(".env");
  setupLog(settings.logLevel);
  const stop = stopSignal();
  await (options.url ? makeOne(settings, options.url, stop) : takeJobs(settings, stop));
});

async function takeJobs(settings: Settings, stop: AbortSignal): Promise<void> {
  requireSettings(settings, "DATABASE_URL", "GEMINI_API_KEY");
  const db = await openDatabase(settings.databaseUrl);
  try {
    const app = await NestFactory.createApplicationContext(WorkerModule.with(settings, db), { logger: nestLog, abortOnError: false });
    log.info("worker started");
    await app.get(Runner).work(stop);
    await app.close();
    log.info("worker stopped");
  } finally {
    await db.end();
  }
}

async function makeOne(settings: Settings, link: string, stop: AbortSignal): Promise<void> {
  const tools = { gemini: new Gemini(settings.geminiKey), cookiesFile: settings.ytDlpCookies };
  const note = await makeOneNote(tools, link, templateFor(options.template), options.work, stop);
  await writeFile(options.out, JSON.stringify(note, null, 2));
  console.log(
    `${note.title}\n${note.sections.length} sections, ${note.flashcards.length} flashcards, ${note.quiz.length} quiz questions, written to ${options.out}`,
  );
  if (note.failed_steps.length > 0) {
    throw new Error(`${options.out} written without: ${note.failed_steps.join(", ")}. Run it again to retry only those`);
  }
}
