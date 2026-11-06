import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { buildView, overallStatus } from "../../src/jobs/view.js";
import { stepNames } from "../../src/pipeline/steps.js";

describe("overall status", () => {
  for (const [name, statuses, held, want] of [
    ["nothing started", ["pending", "pending", "pending", "pending"], false, "queued"],
    ["a step is running", ["running", "pending", "pending", "pending"], true, "running"],
    ["between two steps", ["done", "done", "pending", "pending"], true, "running"],
    ["dead worker's step still counts until taken back", ["done", "running", "pending", "pending"], false, "running"],
    ["retry is waiting", ["done", "done", "pending", "done"], false, "queued"],
    ["everything done", ["done", "done", "done", "done"], false, "done"],
    ["flashcards failed", ["done", "done", "failed", "done"], false, "partial"],
    ["quiz failed", ["done", "done", "done", "failed"], false, "partial"],
    ["notes failed, others saved", ["done", "failed", "done", "done"], false, "failed"],
    ["captions failed", ["failed", "failed", "failed", "failed"], false, "failed"],
  ] as const) {
    test(name, () => assert.equal(overallStatus(stepNames.map((step, i) => ({ name: step, status: statuses[i] })), held), want));
  }
});

test("the note shows as soon as it exists", () => {
  const view = buildView("abc", "neet", true, [
    { name: "captions", status: "done", error: "", result: null },
    // Lists were once saved as null.
    { name: "notes", status: "done", error: "", result: { video_id: "abc", title: "Immunity", key_points: null, mnemonics: null } },
    { name: "flashcards", status: "failed", error: "Plain words.", result: null },
    { name: "quiz", status: "running", error: "", result: null },
  ]);
  assert.equal(view.status, "running");
  assert.equal(view.note?.title, "Immunity");
  assert.deepEqual(view.note?.failed_steps, ["flashcards"]);
  assert.deepEqual([view.note?.key_points, view.note?.mnemonics, view.note?.glossary, view.note?.flashcards, view.note?.quiz], [[], [], [], [], []]);
});

test("no note", () => {
  const view = buildView("abc", "neet", false, [
    { name: "captions", status: "done", error: "", result: null },
    { name: "notes", status: "failed", error: "Plain words.", result: null },
    { name: "flashcards", status: "done", error: "", result: [] },
    { name: "quiz", status: "done", error: "", result: [] },
  ]);
  assert.deepEqual([view.status, view.note, view.error], ["failed", null, "Plain words."]);
});
