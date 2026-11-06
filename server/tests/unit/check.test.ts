import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { Flashcard, Note, Question } from "../../src/notes/note.js";
import { checkFlashcards, checkNote, checkQuiz, snapToLine } from "../../src/pipeline/llm/check.js";
import { flashcardScale, questionScale, targetCount } from "../../src/pipeline/llm/counts.js";
import { general, neet } from "../../src/pipeline/llm/template.js";
import { goodCards, goodQuiz, testLines } from "../helpers.js";

function goodNote(): Note {
  return {
    video_id: "", template: "", title: "", channel: "", source: "", ncert_chapter: "", flashcards: [], quiz: [], failed_steps: [],
    duration_seconds: 100,
    tldr: "What immunity is.",
    key_points: ["T cells differentiate in the thymus."],
    sections: [
      { start_seconds: 0, title: "Immunity", bullets: ["Two types."], exam_mark: "", exam_quote: "" },
      {
        start_seconds: 40,
        title: "Autoimmune disorders",
        bullets: ["Examples include lupus."],
        exam_mark: "Asked 2018, 2024",
        exam_quote: "ये नीट में क्वेश्चन आ चुका है 2024 में और 2018 में भी आया था",
      },
    ],
    mnemonics: [{ topic: "Antibody classes", text: "GAMED: IgG, IgA, IgM, IgE, IgD." }],
    glossary: [{ term: "Antigen", definition: "Triggers an immune response." }],
  };
}

// An empty want means the answer must pass.
function expect(problems: string[], want: string): void {
  if (want === "") assert.deepEqual(problems, []);
  else assert.ok(problems.join("\n").includes(want), `problems ${JSON.stringify(problems)}, want one containing ${want}`);
}

describe("snapping times to lines", () => {
  const lines = [150, 156, 159, 200].map((StartSeconds) => ({ StartSeconds, Text: "" }));
  for (const [name, seconds, want] of [
    ["already on a line", 156, 156],
    ["between two lines goes back to the one being spoken", 158, 156],
    ["at the limit", 164, 159],
    ["too far from any line stays put", 165, 165],
    ["before the first line stays put", 10, 10],
    ["past the last line by a little", 203, 200],
    ["far past the end stays put for the checks", 900, 900],
  ] as const) {
    test(name, () => assert.equal(snapToLine(seconds, lines), want));
  }
  test("no lines", () => assert.equal(snapToLine(5, []), 5));
});

describe("checking a note", () => {
  for (const [name, change, want] of [
    ["good note", () => {}, ""],
    ["missing tldr", (n) => (n.tldr = " "), "tldr is empty"],
    ["no key points", (n) => (n.key_points = []), "key_points is empty"],
    ["no sections", (n) => (n.sections = []), "sections is empty"],
    ["section without a title", (n) => (n.sections[0].title = ""), "sections[0].title is empty"],
    ["section without bullets", (n) => (n.sections[0].bullets = []), "sections[0].bullets is empty"],
    ["time past the end", (n) => (n.sections[1].start_seconds = 101), "outside the lecture"],
    ["negative time", (n) => (n.sections[0].start_seconds = -1), "outside the lecture"],
    ["times out of order", (n) => (n.sections[1].start_seconds = 0), "must be after"],
    ["time on no transcript line", (n) => (n.sections[1].start_seconds = 55), "not the number on any transcript line"],
    ["Hindi in a bullet", (n) => (n.sections[0].bullets[0] = "शुक्राणु"), "must be in English"],
    ["Hindi in the glossary", (n) => (n.glossary[0].term = "शुक्राणु"), "must be in English"],
    ["Hindi in the chapter", (n) => (n.ncert_chapter = "कोशिका"), "ncert_chapter must be in English"],
    ["page number in the chapter", (n) => (n.ncert_chapter = "Biomolecules, page 142"), "chapter name only"],
    ["Hindi in a mnemonic", (n) => (n.mnemonics[0].text = "गेम्ड"), "mnemonics[0].text must be in English"],
    ["mnemonic without a topic", (n) => (n.mnemonics[0].topic = ""), "mnemonics[0].topic is empty"],
    ["Hindi in an exam mark", (n) => (n.sections[1].exam_mark = "2024 में"), "must be in English"],
    ["mark without a quote", (n) => (n.sections[1].exam_quote = ""), "both exam_mark and exam_quote"],
    ["quote without a mark", (n) => (n.sections[1].exam_mark = ""), "both exam_mark and exam_quote"],
    ["invented quote", (n) => (n.sections[1].exam_quote = "ये बहुत इंपॉर्टेंट क्वेश्चन है"), "not in the transcript"],
    ["quote too short", (n) => (n.sections[1].exam_quote = "2024 में"), "too short"],
    ["year the teacher never said", (n) => (n.sections[1].exam_mark = "Asked 2021"), "names 2021"],
  ] as [string, (note: Note) => void, string][]) {
    test(name, () => {
      const note = goodNote();
      change(note);
      expect(checkNote(note, testLines), want);
    });
  }

  test("an exam quote ignores spacing and case", () => {
    const note = goodNote();
    note.sections[1].exam_mark = "Asked 2024";
    note.sections[1].exam_quote = "this came  in neet\nin 2024";
    expect(checkNote(note, [{ StartSeconds: 0, Text: "This came in NEET" }, { StartSeconds: 40, Text: "in 2024 as well" }]), "");
  });
});

describe("checking flashcards", () => {
  for (const [name, change, want] of [
    ["good cards", () => {}, ""],
    ["a few over the target", (c) => c.push(c[0], c[0]), ""],
    ["too few", (c) => c.pop(), "flashcards has 9 items, it needs 10"],
    ["too many", (c) => c.push(...goodCards()), "flashcards has 20 items"],
    ["no answer", (c) => (c[3].answer = " "), "flashcards[3].answer is empty"],
    ["Hindi in a question", (c) => (c[0].question = "शुक्राणु क्या है"), "must be in English"],
    ["time on no transcript line", (c) => (c[0].start_seconds = 41), "not the number on any transcript line"],
    ["time past the end", (c) => (c[0].start_seconds = 101), "outside the lecture"],
  ] as [string, (cards: Flashcard[]) => void, string][]) {
    test(name, () => {
      const cards = goodCards();
      change(cards);
      expect(checkFlashcards(cards, 100, testLines), want);
    });
  }
});

describe("checking a NEET quiz", () => {
  for (const [name, change, want] of [
    ["good quiz", () => {}, ""],
    ["too few", (q) => q.pop(), "quiz has 4 items, it needs 5"],
    ["unknown type", (q) => (q[0].type = "true-false"), `quiz[0].type "true-false"`],
    ["a type missing from the mix", (q) => (q[1].type = "direct"), "has none of: statement"],
    ["statements on one line", (q) => (q[1].question = "Statement I: A. Statement II: B."), "quiz[1].question needs a line break"],
    ["direct question on one line", (q) => (q[0].question = "Where do T cells differentiate?"), ""],
    ["three options", (q) => q[0].options.pop(), "exactly 4 options, it has 3"],
    ["five options", (q) => q[0].options.push("Heart"), "exactly 4 options, it has 5"],
    ["repeated option", (q) => (q[0].options[2] = " thymus"), "options[2] repeats"],
    ["empty option", (q) => (q[0].options[2] = ""), "options[2] is empty"],
    ["answer past the options", (q) => (q[0].answer_index = 4), "answer_index 4"],
    ["negative answer", (q) => (q[0].answer_index = -1), "answer_index -1"],
    ["no explanation", (q) => (q[0].explanation = ""), "quiz[0].explanation is empty"],
    ["Hindi in an option", (q) => (q[0].options[0] = "थाइमस"), "must be in English"],
    ["Hindi in an explanation", (q) => (q[0].explanation = "थाइमस"), "must be in English"],
    ["time on no transcript line", (q) => (q[0].start_seconds = 41), "not the number on any transcript line"],
  ] as [string, (quiz: Question[]) => void, string][]) {
    test(name, () => {
      const quiz = goodQuiz();
      change(quiz);
      expect(checkQuiz(quiz, neet.quizTypes, 100, testLines), want);
    });
  }

  test("still needs all four types", () => {
    const quiz = goodQuiz(["direct", "statement", "direct", "statement", "direct"]);
    expect(checkQuiz(quiz, neet.quizTypes, 100, testLines), "has none of: assertion-reason, match");
  });
});

describe("checking a General quiz", () => {
  for (const [name, change, want] of [
    ["direct and statement", () => {}, ""],
    ["assertion-reason is not allowed", (q) => (q[0].type = "assertion-reason"), `quiz[0].type "assertion-reason" must be one of direct, statement`],
    ["match is not allowed", (q) => (q[2].type = "match"), `quiz[2].type "match"`],
    ["no statement question", (q) => q.forEach((question) => (question.type = "direct")), "has none of: statement"],
    ["statements on one line", (q) => (q[1].question = "Statement I: A. Statement II: B."), "quiz[1].question needs a line break"],
    ["Hindi in a question", (q) => (q[0].question = "थाइमस क्या है"), "must be in English"],
    ["time on no transcript line", (q) => (q[0].start_seconds = 41), "not the number on any transcript line"],
  ] as [string, (quiz: Question[]) => void, string][]) {
    test(name, () => {
      const quiz = goodQuiz(["direct", "statement", "direct", "statement", "direct"]);
      change(quiz);
      expect(checkQuiz(quiz, general.quizTypes, 100, testLines), want);
    });
  }
});

describe("counts scale with the lecture", () => {
  for (const [name, seconds, cards, questions] of [
    ["short lecture hits the minimums", 10 * 60, 10, 5],
    ["68 minutes", 4119, 11, 6],
    ["2 hours", 2 * 60 * 60, 20, 10],
    ["4 hours hits the maximums", 4 * 60 * 60, 40, 20],
  ] as const) {
    test(name, () => {
      assert.equal(targetCount(seconds, flashcardScale), cards);
      assert.equal(targetCount(seconds, questionScale), questions);
    });
  }
});
