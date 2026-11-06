import { readList, readObject, readText, readWhole } from "../core/json.js";

/**
 * The templates a student can pick. A template sets how notes, flashcards and
 * the quiz are made, and how the website scores the quiz.
 */
export const templateNames = ["neet", "general"] as const;
export type TemplateName = (typeof templateNames)[number];

export function isTemplateName(name: string): name is TemplateName {
  return (templateNames as readonly string[]).includes(name);
}

/** One finished note for one lecture. */
export interface Note {
  video_id: string;
  /** Filled in by the server from the job, never by the AI. */
  template: string;
  title: string;
  channel: string;
  duration_seconds: number;
  /** "captions" or "auto-captions" */
  source: string;
  /** Chapter name only, empty if unclear. */
  ncert_chapter: string;
  tldr: string;
  key_points: string[];
  sections: Section[];
  mnemonics: Mnemonic[];
  glossary: GlossaryTerm[];
  flashcards: Flashcard[];
  quiz: Question[];
  /** Steps with nothing to show. A re-run tries them again. */
  failed_steps: string[];
}

/** One topic of the lecture, starting at a moment in the video. */
export interface Section {
  start_seconds: number;
  title: string;
  bullets: string[];
  /** What the teacher said about NEET here, or empty. */
  exam_mark: string;
  /** The teacher's exact words, so the mark can be checked. */
  exam_quote: string;
}

/** One memory trick for one topic. */
export interface Mnemonic {
  topic: string;
  text: string;
}

export interface GlossaryTerm {
  term: string;
  definition: string;
}

/** Tests one fact, and links back to where the lecture teaches it. */
export interface Flashcard {
  question: string;
  answer: string;
  start_seconds: number;
}

/** One quiz question. */
export interface Question {
  /** "direct", "statement", and for NEET also "assertion-reason" or "match" */
  type: string;
  question: string;
  /** Always 4. */
  options: string[];
  /** 0 to 3 */
  answer_index: number;
  explanation: string;
  start_seconds: number;
}

export function readNote(value: unknown): Note {
  const note = readObject(value, "the note");
  return {
    video_id: readText(note.video_id, "video_id"),
    template: readText(note.template, "template"),
    title: readText(note.title, "title"),
    channel: readText(note.channel, "channel"),
    duration_seconds: readWhole(note.duration_seconds, "duration_seconds"),
    source: readText(note.source, "source"),
    ncert_chapter: readText(note.ncert_chapter, "ncert_chapter"),
    tldr: readText(note.tldr, "tldr"),
    key_points: readList(note.key_points, "key_points", readText),
    sections: readList(note.sections, "sections", readSection),
    mnemonics: readList(note.mnemonics, "mnemonics", (item, at) => {
      const mnemonic = readObject(item, at);
      return { topic: readText(mnemonic.topic, `${at}.topic`), text: readText(mnemonic.text, `${at}.text`) };
    }),
    glossary: readList(note.glossary, "glossary", (item, at) => {
      const entry = readObject(item, at);
      return { term: readText(entry.term, `${at}.term`), definition: readText(entry.definition, `${at}.definition`) };
    }),
    flashcards: readFlashcards(note.flashcards),
    quiz: readQuiz(note.quiz),
    failed_steps: readList(note.failed_steps, "failed_steps", readText),
  };
}

function readSection(value: unknown, at: string): Section {
  const section = readObject(value, at);
  return {
    start_seconds: readWhole(section.start_seconds, `${at}.start_seconds`),
    title: readText(section.title, `${at}.title`),
    bullets: readList(section.bullets, `${at}.bullets`, readText),
    exam_mark: readText(section.exam_mark, `${at}.exam_mark`),
    exam_quote: readText(section.exam_quote, `${at}.exam_quote`),
  };
}

export function readFlashcards(value: unknown): Flashcard[] {
  return readList(value, "flashcards", (item, at) => {
    const card = readObject(item, at);
    return {
      question: readText(card.question, `${at}.question`),
      answer: readText(card.answer, `${at}.answer`),
      start_seconds: readWhole(card.start_seconds, `${at}.start_seconds`),
    };
  });
}

export function readQuiz(value: unknown): Question[] {
  return readList(value, "quiz", (item, at) => {
    const question = readObject(item, at);
    return {
      type: readText(question.type, `${at}.type`),
      question: readText(question.question, `${at}.question`),
      options: readList(question.options, `${at}.options`, readText),
      answer_index: readWhole(question.answer_index, `${at}.answer_index`),
      explanation: readText(question.explanation, `${at}.explanation`),
      start_seconds: readWhole(question.start_seconds, `${at}.start_seconds`),
    };
  });
}
