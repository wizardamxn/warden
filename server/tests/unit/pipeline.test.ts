import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import { KnownError, type ErrorCode } from "../../src/core/known-error.js";
import { setupLog } from "../../src/core/log.js";
import { saveJson } from "../../src/pipeline/file-store.js";
import { general, neet } from "../../src/pipeline/llm/template.js";
import { makeOneNote } from "../../src/pipeline/pipeline.js";
import { plainError } from "../../src/pipeline/plain-error.js";
import { stepList, stepsOf } from "../../src/pipeline/steps.js";
import { FakeGemini, never, testId } from "../helpers.js";

setupLog("error");
const files = stepsOf(neet);

/** Fakes a finished captions step, so tests never run yt-dlp. */
async function workDir(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "warden-test-"));
  mkdirSync(join(dir, testId));
  await saveJson(join(dir, testId, "transcript.json"), {
    Video: { ID: testId, Title: "Immunity", Channel: "", DurationSeconds: 100, Source: "auto-captions" },
    Lines: [{ StartSeconds: 0, Text: "immunity" }],
  });
  return dir;
}

const make = (fake: FakeGemini, dir: string) => makeOneNote({ gemini: fake.gemini, cookiesFile: "" }, `https://youtu.be/${testId}`, neet, dir, never);
const saved = (dir: string, file: string) => existsSync(join(dir, testId, file));
const failure: [number, string] = [500, "failed"];

test("files keep their names", () => {
  // Lectures made before templates are kept under these names in .work/.
  assert.deepEqual(stepList(neet).map((step) => step.file), ["transcript.json", "notes-v4.json", "flashcards-v2.json", "quiz-v3.json"]);
});

test("templates share the transcript and keep the other steps apart", () => {
  const [a, b] = [stepList(neet), stepList(general)];
  assert.equal(a[0].file, b[0].file);
  for (const i of [1, 2, 3]) {
    assert.notEqual(a[i].file, b[i].file);
    assert.notEqual(a[i].version, b[i].version);
  }
});

test("finished steps are not repeated", async () => {
  const [fake, dir] = [await FakeGemini.start(), await workDir()];
  const first = await make(fake, dir);
  const second = await make(fake, dir);
  assert.equal(fake.total, 3);
  assert.deepEqual(first, second);
  assert.deepEqual([second.tldr, second.title, second.video_id, second.template], ["Immunity.", "Immunity", testId, "neet"]);
  assert.deepEqual([second.flashcards.length, second.quiz.length, second.failed_steps], [10, 5, []]);
});

test("a failed run keeps the transcript and runs again", async () => {
  const [fake, dir] = [await FakeGemini.start(), await workDir()];
  fake.failing = { notes: failure, flashcards: failure, quiz: failure };
  await assert.rejects(make(fake, dir));
  assert.ok(saved(dir, files.captions.file));
  assert.ok(!saved(dir, files.notes.file), "a failed step must not look finished");
  fake.failing = {};
  await make(fake, dir);
  assert.equal(fake.total, 6);
});

describe("a failed study step keeps the rest", () => {
  for (const [failing, cards, quiz] of [["flashcards", 0, 5], ["quiz", 10, 0]] as const) {
    test(failing, async () => {
      const [fake, dir] = [await FakeGemini.start(), await workDir()];
      fake.failing = { [failing]: failure };
      const note = await make(fake, dir);
      assert.deepEqual([note.flashcards.length, note.quiz.length, note.failed_steps], [cards, quiz, [failing]]);
      assert.ok(!saved(dir, files[failing].file));
      assert.ok(!JSON.stringify(note).includes("null"));

      fake.failing = {};
      const retried = await make(fake, dir);
      assert.deepEqual([retried.flashcards.length, retried.quiz.length, retried.failed_steps], [10, 5, []]);
      assert.deepEqual([fake.total, fake.calls[failing]], [4, 2], "only the failed step should run again");
    });
  }
});

test("a failed notes step still saves the others", async () => {
  const [fake, dir] = [await FakeGemini.start(), await workDir()];
  fake.failing = { notes: failure };
  await assert.rejects(make(fake, dir), /500/);
  assert.ok(saved(dir, files.flashcards.file) && saved(dir, files.quiz.file));
  fake.failing = {};
  await make(fake, dir);
  assert.deepEqual(fake.calls, { notes: 2, flashcards: 1, quiz: 1 });
});

test("a bad link stops before any work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "warden-test-"));
  const fake = await FakeGemini.start();
  await assert.rejects(makeOneNote({ gemini: fake.gemini, cookiesFile: "" }, "https://example.com/video", neet, dir, never), { code: "bad-link" });
  assert.deepEqual(readdirSync(dir), []);
});

describe("students never read the raw error", () => {
  const raw = `gemini returned 429: {"error":{"code":429}}`;
  const known = (code: ErrorCode, cause?: unknown) => new KnownError(code, raw, { cause });
  for (const [name, step, error, want] of [
    ["daily quota", "notes", known("daily-quota"), "tomorrow"],
    ["busy", "quiz", known("busy"), "busy"],
    ["failed checks", "flashcards", known("checks"), "this lecture's flashcards"],
    ["no captions", "captions", known("no-captions"), "no English or Hindi captions"],
    ["too long", "captions", known("too-long"), "4 hour"],
    ["live", "captions", known("no-length"), "live stream"],
    ["yt-dlp broke", "captions", new Error(`yt-dlp: ${raw}`), "from YouTube"],
    ["anything else", "quiz", new Error(raw), "making the quiz"],
    ["notes after no captions", "notes", known("no-transcript", known("no-captions")), "no English or Hindi captions"],
    ["notes after yt-dlp broke", "notes", known("no-transcript", new Error(raw)), "from YouTube"],
  ] as [string, string, unknown, string][]) {
    test(name, () => {
      const got = plainError(step, error);
      assert.ok(got.includes(want), got);
      assert.doesNotMatch(got, /\{|gemini/);
    });
  }
});
