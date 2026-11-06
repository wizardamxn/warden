import { readFlashcards, readNote, readQuiz, type Flashcard, type Note, type Question } from "../notes/note.js";
import { readTranscript, type Transcript } from "./captions/transcript.js";
import type { Usage } from "./llm/gemini.js";
import type { Template } from "./llm/template.js";

/** Plays the prompt version's part for the captions step. */
const captionsVersion = "v1";

/** Every step in the order they run. */
export const stepNames = ["captions", "notes", "flashcards", "quiz"] as const;
export type StepName = (typeof stepNames)[number];

/** One step of the pipeline. A saved result is reused only while its version stays the same. */
export interface Step<T = unknown> {
  name: StepName;
  version: string;
  /** Where a one-off run keeps it. */
  file: string;
  /** Reads a saved result. Nothing saved reads as an empty one. */
  read: (saved: unknown) => T;
}

export interface Steps {
  captions: Step<Transcript>;
  notes: Step<Note>;
  flashcards: Step<Flashcard[]>;
  quiz: Step<Question[]>;
}

/** A template's steps, with its prompt versions. */
export function stepsOf(t: Template): Steps {
  return {
    // The transcript is the same whatever the template, so one-off runs share it.
    captions: { name: "captions", version: captionsVersion, file: "transcript.json", read: readTranscript },
    notes: { name: "notes", version: t.noteVersion, file: `notes-${t.noteVersion}.json`, read: readNote },
    flashcards: { name: "flashcards", version: t.flashcardVersion, file: `flashcards-${t.flashcardVersion}.json`, read: readFlashcards },
    quiz: { name: "quiz", version: t.quizVersion, file: `quiz-${t.quizVersion}.json`, read: readQuiz },
  };
}

/** The same steps as a list, in the order they run. */
export function stepList(t: Template): Step[] {
  const { captions, notes, flashcards, quiz } = stepsOf(t);
  return [captions, notes, flashcards, quiz];
}

/** Whether to run a step. If not, saved is its saved result, if it has one. */
export type Started = { run: true } | { run: false; saved: unknown };

/**
 * Keeps each step's result: local files for a one-off run, Postgres for the
 * worker's jobs. Both run the same pipeline.
 */
export interface Store {
  /** Says whether the step should run. */
  start(step: Step): Promise<Started>;
  /** Saves a finished step's result. */
  done(step: Step, result: unknown, usage: Usage): Promise<void>;
  /** Records that a started step didn't finish. stopped is true if shutdown cut it off. */
  fail(step: Step, reason: unknown, usage: Usage, stopped: boolean): Promise<void>;
}
