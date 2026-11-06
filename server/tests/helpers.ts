import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after } from "node:test";

import type { Settings } from "../src/core/settings.js";
import type { Flashcard, Question } from "../src/notes/note.js";
import type { Line, Transcript } from "../src/pipeline/captions/transcript.js";
import { Gemini } from "../src/pipeline/llm/gemini.js";

export const testId = "VjnHhmST8GY";
export const never = new AbortController().signal;

export const testSettings: Settings = {
  geminiKey: "",
  databaseUrl: "",
  apiAddr: "127.0.0.1:0",
  webOrigin: "http://127.0.0.1:3000",
  logLevel: "error",
  totalDailyCap: 0,
  sampleVideoId: "",
  ytDlpCookies: "",
};

export const testLines: Line[] = [
  { StartSeconds: 0, Text: "आज हम इम्यूनिटी पढ़ेंगे" },
  { StartSeconds: 40, Text: "ये नीट में क्वेश्चन आ चुका है" },
  { StartSeconds: 44, Text: "2024 में और 2018 में भी आया था" },
];

export const testTranscript: Transcript = {
  Video: { ID: testId, Title: "Immunity", Channel: "Test", DurationSeconds: 100, Source: "auto-captions" },
  Lines: testLines,
};

export function goodCards(count = 10): Flashcard[] {
  return Array.from({ length: count }, () => ({ question: "Where do T cells differentiate?", answer: "Thymus", start_seconds: 40 }));
}

export function goodQuiz(types = ["direct", "statement", "assertion-reason", "match", "direct"]): Question[] {
  return types.map((type) => ({
    type,
    question: "Statement I: T cells form in the bone marrow.\nStatement II: They differentiate in the thymus.",
    options: ["Thymus", "Bone marrow", "Spleen", "Liver"],
    answer_index: 1,
    explanation: "T cells mature in the thymus, while B cells mature in the bone marrow.",
    start_seconds: 40,
  }));
}

/** Runs a server on a free port until the tests in this file are over, and returns its address. */
export async function serve(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Wraps text the way Gemini does. */
export function reply(text: string): string {
  return JSON.stringify({
    candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 10 },
  });
}

/** Stands in for Gemini in whole jobs. Every call is counted by step, and answered with a good answer for its step. */
export class FakeGemini {
  calls: Record<string, number> = { notes: 0, flashcards: 0, quiz: 0 };
  /** Steps that get an error: its HTTP status and body. */
  failing: Record<string, [status: number, body: string]> = {};
  /** If set, every call waits for it. */
  hold: Promise<void> | undefined;
  /** Answers every quiz with NEET's question types, even under General. */
  neetQuizOnly = false;
  gemini!: Gemini;

  static async start(): Promise<FakeGemini> {
    const fake = new FakeGemini();
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString();
        const step = body.includes("You write flashcards") ? "flashcards" : body.includes("You write multiple-choice") ? "quiz" : "notes";
        fake.calls[step]++;
        const failing = fake.failing[step];
        // Only the NEET prompts name the exam.
        const answer = fake.answer(step, !body.includes("NEET"));
        void (fake.hold ?? Promise.resolve()).then(() => {
          if (failing) response.writeHead(failing[0]).end(failing[1]);
          else response.end(reply(answer));
        });
      });
    });
    fake.gemini = new Gemini("test-key", { baseUrl: await serve(server), retryWaitMs: 0 });
    return fake;
  }

  private answer(step: string, general: boolean): string {
    if (step === "flashcards") {
      return JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ question: `What is immunity, part ${i + 1}?`, answer: "Resistance to disease." })));
    }
    if (step === "quiz") {
      const types = general && !this.neetQuizOnly ? ["direct", "statement", "direct", "statement", "direct"] : undefined;
      return JSON.stringify(goodQuiz(types).map((question) => ({ ...question, start_seconds: 0 })));
    }
    return `{"tldr":"Immunity.","key_points":["Two types."],"sections":[{"start_seconds":0,"title":"Immunity","bullets":["Two types."],"exam_mark":"","exam_quote":""}]}`;
  }

  get total(): number {
    return this.calls.notes + this.calls.flashcards + this.calls.quiz;
  }
}
