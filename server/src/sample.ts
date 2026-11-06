// The sample program stores a finished note as the sample lecture's job, the
// note anyone can open before signing up. From server/:
//
//	npm run sample -- --video k7Zb1iOV-ys --note ../apps/web/fixtures/k7Zb1iOV-ys.json
//
// Then set SAMPLE_VIDEO_ID to the same video ID for the API.
import "reflect-metadata";

import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { openDatabase } from "./core/database.js";
import { messageOf } from "./core/known-error.js";
import { runProgram } from "./core/program.js";
import { loadSettings, requireSettings } from "./core/settings.js";
import { Queue } from "./jobs/queue.service.js";
import { readNote, type Note } from "./notes/note.js";
import { videoIdOf } from "./pipeline/captions/video-id.js";

const { values: options } = parseArgs({
  options: {
    /** The YouTube video ID of the note. */
    video: { type: "string", default: "" },
    /** A note.json file, as the worker's --url run writes. */
    note: { type: "string", default: "" },
  },
});

runProgram(async () => {
  let id: string;
  try {
    id = videoIdOf(`https://youtu.be/${options.video}`);
  } catch {
    throw new Error("--video must be a YouTube video ID, such as k7Zb1iOV-ys");
  }
  let note: Note;
  try {
    note = readNote(JSON.parse(await readFile(options.note, "utf8")));
  } catch (error) {
    throw new Error(`--note is not a note.json file: ${messageOf(error)}`, { cause: error });
  }
  if (note.video_id !== id) throw new Error(`the note is for video ${JSON.stringify(note.video_id)}, not ${JSON.stringify(id)}`);
  if (note.sections.length === 0 || note.flashcards.length === 0 || note.quiz.length === 0) {
    throw new Error("the note needs sections, flashcards and a quiz to be the sample");
  }

  const settings = loadSettings(".env");
  requireSettings(settings, "DATABASE_URL");
  const db = await openDatabase(settings.databaseUrl);
  try {
    await new Queue(db).saveFinished(id, "neet", note);
  } finally {
    await db.end();
  }
  console.log(`${note.title} saved as the finished NEET note for ${id}. Set SAMPLE_VIDEO_ID=${id} for the API.`);
});
