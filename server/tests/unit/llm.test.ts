import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, test } from "node:test";

import { templateNames, type Question } from "../../src/notes/note.js";
import { Gemini, maxAttempts, model, retryWait, Usage, userTurn, type Turn } from "../../src/pipeline/llm/gemini.js";
import { generalTranscriptRules } from "../../src/pipeline/llm/general-prompts.js";
import { makeFlashcards, makeNote, makeQuiz, shuffleOptions } from "../../src/pipeline/llm/study-material.js";
import { general, neet, templateFor } from "../../src/pipeline/llm/template.js";
import { goodCards, goodQuiz, never, reply, serve, testTranscript } from "../helpers.js";

interface Sent {
  systemInstruction: Turn;
  contents: Turn[];
  generationConfig: { responseMimeType: string; responseJsonSchema: unknown };
}

type Reply = string | { status: number; body: string };

/** Answers each call with the next reply, or the last one again, and keeps the requests. */
async function fakeGemini(...replies: Reply[]): Promise<{ gemini: Gemini; requests: Sent[] }> {
  const requests: Sent[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString()) as Sent);
      // The key goes in a header and never in the URL.
      if (request.headers["x-goog-api-key"] !== "secret-key" || request.url !== `/models/${model}:generateContent`) {
        response.writeHead(400).end(`wrong request: ${request.url}`);
        return;
      }
      const next = replies[Math.min(requests.length, replies.length) - 1];
      if (typeof next === "string") response.end(next);
      else response.writeHead(next.status).end(next.body);
    });
  });
  return { gemini: new Gemini("secret-key", { baseUrl: await serve(server), retryWaitMs: 0 }), requests };
}

const generate = (gemini: Gemini, usage = new Usage(), signal = never) => gemini.generate("be brief", [userTurn("hi")], `{"type":"object"}`, usage, signal);

describe("calling Gemini", () => {
  test("reads the answer and skips thoughts", async () => {
    const { gemini, requests } = await fakeGemini(`{
      "candidates": [{
        "content": {"parts": [{"text": "thinking", "thought": true}, {"text": "{\\"a\\":"}, {"text": "1}"}]},
        "finishReason": "STOP"
      }],
      "usageMetadata": {"promptTokenCount": 2000000, "candidatesTokenCount": 800000, "thoughtsTokenCount": 200000}
    }`);
    const usage = new Usage();
    assert.equal(await generate(gemini, usage), `{"a":1}`);
    assert.deepEqual([usage.inputTokens, usage.outputTokens, usage.costUsd, usage.costRupees], [2_000_000, 1_000_000, 2, 170]);
    assert.deepEqual(requests[0], {
      systemInstruction: { parts: [{ text: "be brief" }] },
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: { type: "object" } },
    });
  });

  for (const [name, answer, want] of [
    ["cut off", `{"candidates":[{"finishReason":"MAX_TOKENS"}]}`, /stopped early: MAX_TOKENS/],
    ["blocked", `{"promptFeedback":{"blockReason":"SAFETY"}}`, /no answer/],
    ["not json", "oops", /read gemini response/],
  ] as const) {
    test(name, async () => {
      const { gemini } = await fakeGemini(answer);
      await assert.rejects(generate(gemini), want);
    });
  }

  test("a cut-off answer still counts its tokens", async () => {
    const { gemini } = await fakeGemini(`{"candidates":[{"finishReason":"MAX_TOKENS"}],"usageMetadata":{"promptTokenCount":7}}`);
    const usage = new Usage();
    await assert.rejects(generate(gemini, usage));
    assert.equal(usage.inputTokens, 7);
  });

  for (const status of [400, 404, 500]) {
    test(`${status} is not retried, and the error doesn't leak the key`, async () => {
      const { gemini, requests } = await fakeGemini({ status, body: "model not found" });
      await assert.rejects(generate(gemini), (error: Error) => {
        assert.match(error.message, new RegExp(`${status} .*model not found`));
        assert.ok(!error.stack!.includes("secret-key"));
        return true;
      });
      assert.equal(requests.length, 1);
    });
  }

  const quota = (quotaId: string, retryDelay: string) =>
    JSON.stringify({
      error: {
        code: 429,
        details: [
          { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId }] },
          { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay },
        ],
      },
    });
  const perMinute = quota("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "0.06s");

  test("a used-up daily quota stops at once", async () => {
    const { gemini, requests } = await fakeGemini({ status: 429, body: quota("GenerateRequestsPerDayPerProjectPerModel-FreeTier", "40s") });
    await assert.rejects(generate(gemini), { code: "daily-quota" });
    assert.equal(requests.length, 1);
  });

  test("a per-minute limit waits for the hint", async () => {
    const refusal = { status: 429, body: perMinute };
    const { gemini, requests } = await fakeGemini(refusal, refusal, reply("{}"));
    const started = performance.now();
    await generate(gemini);
    assert.equal(requests.length, 3);
    // Timers may fire a touch early.
    assert.ok(performance.now() - started >= 115);
  });

  for (const [name, status, body] of [
    ["429 that names no limit", 429, `{"error":{"code":429}}`],
    ["429 that is not json", 429, "slow down"],
    ["503", 503, `{"error":{"code":503,"message":"high demand"}}`],
  ] as const) {
    test(`${name} is retried`, async () => {
      const { gemini, requests } = await fakeGemini({ status, body }, { status, body }, reply("{}"));
      assert.equal(await generate(gemini), "{}");
      assert.equal(requests.length, 3);
    });
  }

  test("gives up when it stays busy", async () => {
    const { gemini, requests } = await fakeGemini({ status: 503, body: "high demand" });
    await assert.rejects(generate(gemini), { code: "busy" });
    assert.equal(requests.length, maxAttempts);
  });

  test("a long hint is capped", () => {
    assert.equal(retryWait(quota("x", "86400s")), 120_000);
    assert.equal(retryWait(quota("x", "soon")), undefined);
  });

  test("shutdown ends the wait and the call", async () => {
    const { gemini } = await fakeGemini({ status: 429, body: quota("PerMinute", "100s") });
    const started = performance.now();
    await assert.rejects(generate(gemini, new Usage(), AbortSignal.timeout(50)));
    assert.ok(performance.now() - started < 5000);
  });

  test("needs a key", async () => {
    await assert.rejects(generate(new Gemini("")), /server\/\.env/);
  });
});

const goodAnswer = `{
  "video_id": "madeUpByAI1",
  "title": "Made up by the AI",
  "ncert_chapter": "Human Health and Disease",
  "tldr": "What immunity is.",
  "key_points": ["Two types."],
  "sections": [{"start_seconds": 0, "title": "Immunity", "bullets": ["Two types."], "exam_mark": "", "exam_quote": ""}],
  "mnemonics": [{"topic": "Antibody classes", "text": "GAMED"}],
  "glossary": []
}`;

const withMark = (mark: string, quote: string) => JSON.stringify({
  tldr: "What immunity is.",
  key_points: ["Two types."],
  sections: [{ start_seconds: 0, title: "Immunity", bullets: ["Two types."], exam_mark: mark, exam_quote: quote }],
  glossary: [],
});

describe("making a note", () => {
  const make = (gemini: Gemini, usage = new Usage(), template = neet) => makeNote(gemini, template, testTranscript, usage, never);

  test("fills in our own fields and sends the transcript", async () => {
    const { gemini, requests } = await fakeGemini(reply(goodAnswer));
    const usage = new Usage();
    const note = await make(gemini, usage);
    assert.deepEqual([note.video_id, note.title, note.channel, note.duration_seconds, note.source], ["VjnHhmST8GY", "Immunity", "Test", 100, "auto-captions"]);
    assert.equal(note.ncert_chapter, "Human Health and Disease");
    assert.equal(note.mnemonics.length, 1);
    assert.deepEqual([usage.inputTokens, usage.outputTokens], [1000, 110]);
    const prompt = requests[0].contents[0].parts[0].text;
    assert.ok(prompt.includes("[40] ये नीट में क्वेश्चन आ चुका है"));
    assert.ok(prompt.includes("Write about 3 sections"));
  });

  test("sends problems back once", async () => {
    const bad = `{"tldr": "", "key_points": ["x"], "sections": [{"start_seconds": 0, "title": "t", "bullets": ["b"]}], "glossary": []}`;
    const { gemini, requests } = await fakeGemini(reply(bad), reply(goodAnswer));
    const usage = new Usage();
    assert.equal((await make(gemini, usage)).tldr, "What immunity is.");
    assert.equal(usage.inputTokens, 2000, "both calls should count");
    const second = requests[1].contents;
    assert.deepEqual(second.map((turn) => turn.role), ["user", "model", "user"]);
    assert.equal(second[1].parts[0].text, bad);
    assert.ok(second[2].parts[0].text.includes("- tldr is empty"));
  });

  test("drops an exam mark it cannot verify", async () => {
    const { gemini } = await fakeGemini(reply(withMark("Asked 2024", "made up words said in 2024")));
    const note = await make(gemini);
    assert.equal(note.tldr, "What immunity is.");
    assert.deepEqual([note.sections[0].exam_mark, note.sections[0].exam_quote], ["", ""]);
  });

  test("keeps a proven exam mark", async () => {
    const { gemini, requests } = await fakeGemini(reply(withMark("Asked 2024", "ये नीट में क्वेश्चन आ चुका है 2024 में")));
    assert.equal((await make(gemini)).sections[0].exam_mark, "Asked 2024");
    assert.equal(requests.length, 1);
  });

  test("only rescues a whole answer", async () => {
    // Everything before the bad field looks like a good note.
    const wrongShape = `{"tldr": "What immunity is.", "key_points": ["Two types."],
      "sections": [{"start_seconds": 0, "title": "Immunity", "bullets": ["Two types."]}], "glossary": "oops"}`;
    const { gemini } = await fakeGemini(reply(wrongShape));
    await assert.rejects(make(gemini), { code: "checks" });
  });

  test("gives up after two bad answers", async () => {
    const { gemini, requests } = await fakeGemini(reply("not json"), reply(`{"tldr": ""}`));
    const usage = new Usage();
    await assert.rejects(make(gemini, usage), /tldr is empty/);
    assert.equal(requests.length, 2);
    assert.equal(usage.inputTokens, 2000, "failed calls still cost money");
  });

  test("General leaves out the chapter and the exam", async () => {
    const { gemini, requests } = await fakeGemini(reply(`{"tldr": "What a derivative is.", "key_points": ["Slope of a curve."],
      "sections": [{"start_seconds": 0, "title": "Derivatives", "bullets": ["The slope at a point."]}], "mnemonics": [], "glossary": []}`));
    const note = await make(gemini, new Usage(), general);
    assert.deepEqual([note.ncert_chapter, note.sections[0].title], ["", "Derivatives"]);
    assert.doesNotMatch(JSON.stringify(requests[0].generationConfig), /ncert_chapter|exam_mark/);
  });
});

describe("making flashcards and a quiz", () => {
  test("flashcards", async () => {
    const { gemini, requests } = await fakeGemini(reply(JSON.stringify(goodCards())));
    assert.equal((await makeFlashcards(gemini, neet, testTranscript, new Usage(), never)).length, 10);
    assert.match(requests[0].contents[0].parts[0].text, /Write 10 flashcards[^]*\[40\] ये नीट/);
  });

  test("a time between two lines needs no fix-up", async () => {
    const cards = goodCards();
    cards[0].start_seconds = 42;
    const { gemini, requests } = await fakeGemini(reply(JSON.stringify(cards)));
    assert.equal((await makeFlashcards(gemini, neet, testTranscript, new Usage(), never))[0].start_seconds, 40);
    assert.equal(requests.length, 1);
  });

  test("quiz", async () => {
    const { gemini, requests } = await fakeGemini(reply(JSON.stringify(goodQuiz())));
    assert.equal((await makeQuiz(gemini, neet, testTranscript, new Usage(), never)).length, 5);
    assert.match(requests[0].contents[0].parts[0].text, /Write 5 questions[^]*\[40\] ये नीट/);
  });

  const generalQuiz = () => goodQuiz(["direct", "statement", "direct", "statement", "direct"]);

  test("General quiz has its own prompt and types", async () => {
    const { gemini, requests } = await fakeGemini(reply(JSON.stringify(generalQuiz())));
    await makeQuiz(gemini, general, testTranscript, new Usage(), never);
    assert.ok(JSON.stringify(requests[0].generationConfig).includes(`"enum":["direct","statement"]`));
    assert.ok(!requests[0].systemInstruction.parts[0].text.includes("NEET"));
  });

  const badCards = goodCards();
  badCards[0].start_seconds = 70; // too far from any line to snap
  const badQuiz = goodQuiz();
  badQuiz[0].answer_index = 9;
  const neetType = generalQuiz();
  neetType[0].type = "assertion-reason";
  for (const [name, make, bad, good, problem] of [
    ["flashcards", (g) => makeFlashcards(g, neet, testTranscript, new Usage(), never), badCards, goodCards(), "flashcards[0].start_seconds 70"],
    ["quiz", (g) => makeQuiz(g, neet, testTranscript, new Usage(), never), badQuiz, goodQuiz(), "quiz[0].answer_index 9"],
    ["General quiz", (g) => makeQuiz(g, general, testTranscript, new Usage(), never), neetType, generalQuiz(), `quiz[0].type "assertion-reason"`],
  ] as [string, (gemini: Gemini) => Promise<unknown>, unknown, unknown, string][]) {
    test(`${name} fixed on the second try`, async () => {
      const { gemini, requests } = await fakeGemini(reply(JSON.stringify(bad)), reply(JSON.stringify(good)));
      await make(gemini);
      assert.ok(requests[1].contents[2].parts[0].text.includes(problem));
    });
    test(`${name} stops after two bad answers`, async () => {
      const { gemini, requests } = await fakeGemini(reply(JSON.stringify(bad)));
      await assert.rejects(make(gemini), (error: Error) => error.message.includes(problem));
      assert.equal(requests.length, 2);
    });
  }

  test("shuffling moves direct and match options only", () => {
    const seen = new Set<number>();
    const question = (type: string, options: string[], answer_index: number): Question => ({ type, options, answer_index, question: "", explanation: "", start_seconds: 0 });
    for (let i = 0; i < 200; i++) {
      const quiz = [
        question("direct", ["right", "b", "c", "d"], 0),
        question("assertion-reason", ["1", "2", "3", "4"], 2),
        question("statement", ["1", "2", "3", "4"], 1),
      ];
      shuffleOptions(quiz);
      assert.equal(quiz[0].options[quiz[0].answer_index], "right");
      assert.deepEqual([...quiz[0].options].sort(), ["b", "c", "d", "right"]);
      seen.add(quiz[0].answer_index);
      assert.deepEqual([quiz[1].options, quiz[1].answer_index, quiz[2].options, quiz[2].answer_index], [["1", "2", "3", "4"], 2, ["1", "2", "3", "4"], 1]);
    }
    assert.equal(seen.size, 4);
  });
});

describe("templates", () => {
  test("found by name", () => {
    for (const name of templateNames) assert.equal(templateFor(name).name, name);
    assert.throws(() => templateFor("jee"), /unknown template "jee"/);
  });

  test("General prompts leave out the exam and keep the shared rules", () => {
    const examWords = /\b(neet|ncert|pyq|exams?|assertion|match|medical)\b|exam_/i;
    const texts = [general.noteInstructions, general.noteSchema, general.flashcardInstructions, general.quizInstructions, general.quizSchema, generalTranscriptRules];
    for (const text of texts) assert.doesNotMatch(text, examWords);
    for (const rule of ["in English, in Latin letters", "start_seconds is the number in brackets"]) {
      assert.ok(general.flashcardInstructions.includes(rule) && general.quizInstructions.includes(rule), rule);
    }
  });
});
