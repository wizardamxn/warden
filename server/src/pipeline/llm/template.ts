import type { TemplateName } from "../../notes/note.js";
import {
  generalFlashcardInstructions,
  generalNoteInstructions,
  generalNoteSchema,
  generalQuizInstructions,
  generalQuizSchema,
} from "./general-prompts.js";
import { flashcardInstructions, noteInstructions, noteSchema, quizInstructions, quizSchema } from "./neet-prompts.js";

/**
 * One way of making a lecture's notes, flashcards and quiz. A student picks one,
 * and every job is made with one.
 *
 * Each prompt has its own version, so changing one doesn't throw away the other
 * two steps' saved results. Change it when the prompt changes. Versions only
 * compare within one template, because a job is one video and one template.
 */
export interface Template {
  name: TemplateName;
  noteVersion: string;
  flashcardVersion: string;
  quizVersion: string;
  /** A quiz needs at least one question of each. */
  quizTypes: string[];

  noteInstructions: string;
  noteSchema: string;
  flashcardInstructions: string;
  quizInstructions: string;
  quizSchema: string;
}

/** The template built first: NCERT chapter, exam marks and the NEET quiz mix. */
export const neet: Template = {
  name: "neet",
  noteVersion: "v4",
  flashcardVersion: "v2",
  quizVersion: "v3",
  quizTypes: ["direct", "statement", "assertion-reason", "match"],

  noteInstructions,
  noteSchema,
  flashcardInstructions,
  quizInstructions,
  quizSchema,
};

/** For any subject: no exam, no textbook, and a quiz of direct and statement questions only. */
export const general: Template = {
  name: "general",
  // Named apart from NEET's, so a one-off run's files never mix them up.
  noteVersion: "general-v1",
  flashcardVersion: "general-v1",
  quizVersion: "general-v1",
  quizTypes: ["direct", "statement"],

  noteInstructions: generalNoteInstructions,
  noteSchema: generalNoteSchema,
  flashcardInstructions: generalFlashcardInstructions,
  quizInstructions: generalQuizInstructions,
  quizSchema: generalQuizSchema,
};

/** Finds a template by the name stored on a job or a student. */
export function templateFor(name: string): Template {
  const template = [neet, general].find((t) => t.name === name);
  if (!template) throw new Error(`unknown template ${JSON.stringify(name)}`);
  return template;
}
