import { randomInt } from "node:crypto";

import { log } from "../../core/log.js";
import { readFlashcards, readNote, readQuiz, type Flashcard, type Note, type Question } from "../../notes/note.js";
import { formatLines, type Transcript } from "../captions/transcript.js";
import { ask } from "./ask.js";
import { checkFlashcards, checkNote, checkQuiz, dropBadExamMarks, snapToLine } from "./check.js";
import { flashcardScale, questionScale, sectionScale, targetCount } from "./counts.js";
import type { Gemini, Usage } from "./gemini.js";
import { flashcardSchema } from "./neet-prompts.js";
import type { Template } from "./template.js";

/** What every step reads: the lecture itself. */
export function lecturePrompt({ Video, Lines }: Transcript): string {
  const minutes = Math.floor(Video.DurationSeconds / 60);
  return `Lecture title: ${Video.Title}\nLecture length: ${minutes} minutes\n\n<transcript>\n${formatLines(Lines)}</transcript>`;
}

/**
 * Asks Gemini for a note and checks it. A note that still fails only because of
 * its exam marks is kept without them.
 */
export function makeNote(gemini: Gemini, template: Template, transcript: Transcript, usage: Usage, signal: AbortSignal): Promise<Note> {
  const { Video, Lines } = transcript;
  const target = targetCount(Video.DurationSeconds, sectionScale);
  const question = {
    step: "notes",
    instructions: template.noteInstructions,
    schema: template.noteSchema,
    prompt: `Write about ${target} sections, with 3 to 8 bullets in each.\n\n${lecturePrompt(transcript)}`,
    read: readNote,
    check: (note: Note) => {
      // Filled in here, never taken from the AI.
      note.video_id = Video.ID;
      note.title = Video.Title;
      note.channel = Video.Channel;
      note.duration_seconds = Video.DurationSeconds;
      note.source = Video.Source;
      snapAll(note.sections, transcript);
      return checkNote(note, Lines);
    },
    // A mark we can't verify isn't worth losing the whole note over.
    rescue: (note: Note) => {
      const kept = dropBadExamMarks(note, Lines);
      if (kept) log.warn("dropped the exam marks that failed, kept the note");
      return kept;
    },
  };
  return ask(gemini, question, usage, signal);
}

/** Asks Gemini for flashcards and checks them. */
export function makeFlashcards(gemini: Gemini, template: Template, transcript: Transcript, usage: Usage, signal: AbortSignal): Promise<Flashcard[]> {
  const { Video, Lines } = transcript;
  const question = {
    step: "flashcards",
    instructions: template.flashcardInstructions,
    schema: flashcardSchema,
    prompt: `Write ${targetCount(Video.DurationSeconds, flashcardScale)} flashcards.\n\n${lecturePrompt(transcript)}`,
    read: readFlashcards,
    check: (cards: Flashcard[]) => {
      snapAll(cards, transcript);
      return checkFlashcards(cards, Video.DurationSeconds, Lines);
    },
  };
  return ask(gemini, question, usage, signal);
}

/** Asks Gemini for quiz questions and checks them. */
export async function makeQuiz(gemini: Gemini, template: Template, transcript: Transcript, usage: Usage, signal: AbortSignal): Promise<Question[]> {
  const { Video, Lines } = transcript;
  const question = {
    step: "quiz",
    instructions: template.quizInstructions,
    schema: template.quizSchema,
    prompt: `Write ${targetCount(Video.DurationSeconds, questionScale)} questions.\n\n${lecturePrompt(transcript)}`,
    read: readQuiz,
    check: (quiz: Question[]) => {
      snapAll(quiz, transcript);
      return checkQuiz(quiz, template.quizTypes, Video.DurationSeconds, Lines);
    },
  };
  const quiz = await ask(gemini, question, usage, signal);
  shuffleOptions(quiz);
  return quiz;
}

function snapAll(items: { start_seconds: number }[], { Lines }: Transcript): void {
  for (const item of items) item.start_seconds = snapToLine(item.start_seconds, Lines);
}

/**
 * Moves the right answer to a random place, because Gemini tends to put it
 * first. Statement and assertion-reason options keep the fixed order NEET prints
 * them in.
 */
export function shuffleOptions(quiz: Question[]): void {
  for (const question of quiz) {
    if (question.type !== "direct" && question.type !== "match") continue;
    const options = question.options.map((text, i) => ({ text, right: i === question.answer_index }));
    for (let i = options.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [options[i], options[j]] = [options[j], options[i]];
    }
    question.options = options.map((option) => option.text);
    question.answer_index = options.findIndex((option) => option.right);
  }
}
