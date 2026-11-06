import { words } from "../../core/text.js";
import type { Flashcard, Note, Question, Section } from "../../notes/note.js";
import type { Line } from "../captions/transcript.js";
import { flashcardScale, questionScale, targetCount, type Scale } from "./counts.js";

const minQuoteWords = 3;
const optionCount = 4;
const maxSnapSeconds = 5;

/**
 * Moves a time the AI wrote back to the line being spoken then, because it often
 * lands a second or two between lines. A time further off stays as it is, so the
 * checks can catch it.
 */
export function snapToLine(seconds: number, lines: Line[]): number {
  const spoken = lines.findLast((line) => line.StartSeconds <= seconds);
  return spoken && seconds - spoken.StartSeconds <= maxSnapSeconds ? spoken.StartSeconds : seconds;
}

/** Collects what's wrong with an answer from the AI. */
class Checker {
  readonly problems: string[] = [];
  private readonly lineStarts: Set<number>;

  constructor(lines: Line[]) {
    this.lineStarts = new Set(lines.map((line) => line.StartSeconds));
  }

  add(problem: string): void {
    this.problems.push(problem);
  }

  english(field: string, text: string): void {
    if (hasDevanagari(text)) this.add(`${field} must be in English`);
  }

  required(field: string, text: string): void {
    if (text.trim() === "") this.add(`${field} is empty`);
    this.english(field, text);
  }

  /** Makes sure a time is one of the transcript's own, so a link back to the video lands where something is really said. */
  startTime(name: string, seconds: number, durationSeconds: number): void {
    if (seconds < 0 || seconds > durationSeconds) {
      this.add(`${name}.start_seconds ${seconds} is outside the lecture, which is ${durationSeconds} seconds long`);
    } else if (!this.lineStarts.has(seconds)) {
      this.add(`${name}.start_seconds ${seconds} is not the number on any transcript line`);
    }
  }

  /**
   * Allows a fifth either side of the target, within the limits. Asking for exact
   * numbers would lose a good answer over one extra card.
   */
  count(field: string, got: number, durationSeconds: number, scale: Scale): void {
    const target = targetCount(durationSeconds, scale);
    const slack = Math.floor(target / 5);
    if (got < Math.max(scale.lowest, target - slack) || got > Math.min(scale.highest, target + slack)) {
      this.add(`${field} has ${got} items, it needs ${target}`);
    }
  }
}

/**
 * Lists everything wrong with a note. The note comes from the AI, so nothing in
 * it is trusted. An empty list means it passed.
 */
export function checkNote(note: Note, lines: Line[]): string[] {
  const c = new Checker(lines);

  c.english("ncert_chapter", note.ncert_chapter);
  if (/[0-9]/.test(note.ncert_chapter)) c.add("ncert_chapter must be the chapter name only, with no numbers");
  c.required("tldr", note.tldr);
  if (note.key_points.length === 0) c.add("key_points is empty");
  note.key_points.forEach((point, i) => c.required(`key_points[${i}]`, point));

  if (note.sections.length === 0) c.add("sections is empty");
  const spoken = spokenWords(lines);
  let previousStart = -1;
  note.sections.forEach((section, i) => {
    const name = `sections[${i}]`;
    c.required(`${name}.title`, section.title);
    c.startTime(name, section.start_seconds, note.duration_seconds);
    if (section.start_seconds <= previousStart) {
      c.add(`${name}.start_seconds ${section.start_seconds} must be after the section before it`);
    }
    previousStart = section.start_seconds;

    if (section.bullets.length === 0) c.add(`${name}.bullets is empty`);
    section.bullets.forEach((bullet, j) => c.required(`${name}.bullets[${j}]`, bullet));
    for (const problem of checkExamMark(section, spoken)) c.add(`${name} ${problem}`);
  });

  note.mnemonics.forEach((mnemonic, i) => {
    c.required(`mnemonics[${i}].topic`, mnemonic.topic);
    c.required(`mnemonics[${i}].text`, mnemonic.text);
  });
  note.glossary.forEach((entry, i) => {
    c.required(`glossary[${i}].term`, entry.term);
    c.required(`glossary[${i}].definition`, entry.definition);
  });
  return c.problems;
}

/** Lists everything wrong with a lecture's flashcards. */
export function checkFlashcards(cards: Flashcard[], durationSeconds: number, lines: Line[]): string[] {
  const c = new Checker(lines);
  c.count("flashcards", cards.length, durationSeconds, flashcardScale);
  cards.forEach((card, i) => {
    const name = `flashcards[${i}]`;
    c.required(`${name}.question`, card.question);
    c.required(`${name}.answer`, card.answer);
    c.startTime(name, card.start_seconds, durationSeconds);
  });
  return c.problems;
}

/**
 * Lists everything wrong with a lecture's quiz. types are the template's
 * question types: each one is needed, and no other is allowed.
 */
export function checkQuiz(quiz: Question[], types: string[], durationSeconds: number, lines: Line[]): string[] {
  const c = new Checker(lines);
  c.count("quiz", quiz.length, durationSeconds, questionScale);

  quiz.forEach((question, i) => {
    const name = `quiz[${i}]`;
    if (!types.includes(question.type)) {
      c.add(`${name}.type ${JSON.stringify(question.type)} must be one of ${types.join(", ")}`);
    }
    c.required(`${name}.question`, question.question);
    if (question.type !== "direct" && !question.question.includes("\n")) {
      c.add(`${name}.question needs a line break between its statements or list items`);
    }
    c.required(`${name}.explanation`, question.explanation);
    c.startTime(name, question.start_seconds, durationSeconds);

    if (question.options.length !== optionCount) {
      c.add(`${name} needs exactly ${optionCount} options, it has ${question.options.length}`);
    }
    const seen = new Set<string>();
    question.options.forEach((option, j) => {
      c.required(`${name}.options[${j}]`, option);
      if (seen.has(squeeze(option))) c.add(`${name}.options[${j}] repeats another option`);
      seen.add(squeeze(option));
    });
    if (question.answer_index < 0 || question.answer_index >= optionCount) {
      c.add(`${name}.answer_index ${question.answer_index} must be 0 to ${optionCount - 1}`);
    }
  });

  const missing = types.filter((type) => !quiz.some((question) => question.type === type));
  if (missing.length > 0) c.add(`quiz needs at least one question of each type, it has none of: ${missing.join(", ")}`);
  return c.problems;
}

/**
 * Makes sure a mark is backed by what the teacher really said. Students will
 * trust "Asked 2024", so an invented one must never get through.
 */
function checkExamMark(section: Section, spoken: string): string[] {
  const mark = section.exam_mark.trim();
  const quote = squeeze(section.exam_quote);
  if (mark === "" && quote === "") return [];
  if (mark === "" || quote === "") return ["needs both exam_mark and exam_quote, or neither"];

  const problems: string[] = [];
  if (hasDevanagari(mark)) problems.push("exam_mark must be in English");
  if (words(quote).length < minQuoteWords) problems.push("exam_quote is too short to check");
  if (!spoken.includes(quote)) {
    problems.push(`exam_quote ${JSON.stringify(section.exam_quote)} is not in the transcript, copy the exact words`);
  }
  for (const [year] of mark.matchAll(/\b(19|20)\d{2}\b/g)) {
    if (!quote.includes(year)) problems.push(`exam_mark names ${year} but exam_quote doesn't say it`);
  }
  return problems;
}

/** Clears every mark that fails its check, in place. True if the note then passes everything else. */
export function dropBadExamMarks(note: Note, lines: Line[]): boolean {
  const spoken = spokenWords(lines);
  for (const section of note.sections) {
    if (checkExamMark(section, spoken).length > 0) {
      section.exam_mark = "";
      section.exam_quote = "";
    }
  }
  return checkNote(note, lines).length === 0;
}

function hasDevanagari(text: string): boolean {
  return /\p{Script=Devanagari}/u.test(text);
}

/** Makes text comparable: lower case, single spaces. */
function squeeze(text: string): string {
  return words(text).join(" ").toLowerCase();
}

/** Joins the transcript without its times, so a quote can run across lines. */
function spokenWords(lines: Line[]): string {
  return squeeze(lines.map((line) => line.Text).join(" "));
}
