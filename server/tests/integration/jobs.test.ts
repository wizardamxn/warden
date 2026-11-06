import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { Job } from "../../src/jobs/job.js";
import type { Queue } from "../../src/jobs/queue.service.js";
import { Usage } from "../../src/pipeline/llm/gemini.js";
import { neet } from "../../src/pipeline/llm/template.js";
import { stepsOf } from "../../src/pipeline/steps.js";
import { FakeGemini, testId } from "../helpers.js";
import { needsPostgres, runNext, seedVideo, stepOf, testQueue, video } from "./setup.js";

const steps = stepsOf(neet);

async function claim(queue: Queue): Promise<Job> {
  const claimed = await queue.claim();
  assert.ok(claimed, "expected a job to claim");
  return claimed.job;
}

async function seeded(): Promise<Queue> {
  const queue = await testQueue();
  await seedVideo(queue, testId);
  return queue;
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; !condition(); i++) {
    assert.ok(i < 1000, "timed out waiting");
    await sleep(5);
  }
}

describe("jobs", needsPostgres, () => {
  test("two workers cannot claim the same job", async () => {
    const queue = await testQueue();
    for (let i = 0; i < 5; i++) await seedVideo(queue, video(i));

    const claimed: number[] = [];
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        // Holding each job keeps it taken, as a busy worker would.
        for (let next = await queue.claim(); next; next = await queue.claim()) claimed.push(next.job.id);
      }),
    );
    assert.equal(claimed.length, 5);
    assert.equal(new Set(claimed).size, 5);
  });

  test("a step's result and marker are atomic", async () => {
    const queue = await seeded();
    const job = await claim(queue);
    assert.deepEqual(await job.start(steps.notes), { run: true });

    // Postgres refuses a NUL character in JSON, so this save fails part way.
    await assert.rejects(job.done(steps.notes, { tldr: "bad\0text" }, new Usage()));
    let step = await stepOf(queue, testId, "notes");
    assert.deepEqual([step.status, step.has_result], ["running", false], "a failed save must change nothing");
    await assert.rejects(queue.db.query(`UPDATE job_steps SET status = 'done', result = NULL WHERE name = 'notes'`), /done_has_result/);

    const usage = Object.assign(new Usage(), { inputTokens: 1000, outputTokens: 100 });
    await job.done(steps.notes, { tldr: "good" }, usage);
    step = await stepOf(queue, testId, "notes");
    assert.deepEqual([step.status, step.has_result, step.input_tokens], ["done", true, 1000]);
    const { rows } = await queue.db.query<{ cost_usd: string }>(`SELECT cost_usd FROM job_steps WHERE name = 'notes'`);
    assert.equal(Number(rows[0].cost_usd), usage.costUsd);
  });

  test("a crashed step is reclaimable after the timeout", async () => {
    const queue = await seeded();
    queue.stuckAfterMs = 300;

    // This worker dies mid-step: no release, no failure recorded.
    const dead = await claim(queue);
    await dead.start(steps.notes);
    assert.equal(await queue.claim(), undefined);

    await sleep(400);
    const claimed = await queue.claim();
    assert.deepEqual(claimed?.takenBack, ["notes"]);
    assert.equal((await stepOf(queue, testId, "notes")).status, "pending");

    // The old worker wakes up late. Its result must not land.
    await assert.rejects(dead.done(steps.notes, { tldr: "stale" }, new Usage()), { code: "lost-step" });
    assert.equal((await stepOf(queue, testId, "notes")).has_result, false);
    assert.equal(await dead.renew(), false);

    assert.deepEqual(await claimed.job.start(steps.notes), { run: true });
    assert.equal((await stepOf(queue, testId, "notes")).attempts, 2);
  });

  test("a step that keeps crashing stops", async () => {
    const queue = await seeded();
    queue.stuckAfterMs = 100;
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(await (await claim(queue)).start(steps.notes), { run: true });
      await sleep(120);
    }
    await claim(queue);
    const step = await stepOf(queue, testId, "notes");
    assert.equal(step.status, "failed");
    assert.notEqual(step.error, "");
  });

  test("a slow job keeps its hold", async () => {
    const queue = await seeded();
    queue.stuckAfterMs = 400;
    const fake = await FakeGemini.start();
    const hold = Promise.withResolvers<void>();
    fake.hold = hold.promise;
    const finished = runNext(queue, fake.gemini);

    // Well past the timeout, the job is still held by the worker running it.
    await sleep(1000);
    assert.equal(await queue.claim(), undefined);
    assert.equal((await queue.get(testId, "neet")).status, "running");
    hold.resolve();
    await finished;
    const step = await stepOf(queue, testId, "notes");
    assert.deepEqual([step.status, step.attempts], ["done", 1]);
  });

  test("a worker that lost its job stops working on it", async () => {
    const queue = await seeded();
    queue.stuckAfterMs = 200;
    const fake = await FakeGemini.start();
    fake.hold = new Promise(() => {});
    const finished = runNext(queue, fake.gemini);
    await waitFor(() => fake.calls.notes === 1);
    await queue.db.query(`UPDATE jobs SET locked_by = 'someone else', locked_until = now() + interval '1 hour'`);
    assert.equal(await finished, true);
    assert.deepEqual(fake.calls, { notes: 1, flashcards: 0, quiz: 0 });
    const { rows } = await queue.db.query<{ locked_by: string }>("SELECT locked_by FROM jobs");
    assert.equal(rows[0].locked_by, "someone else", "it must not release a job it doesn't hold");
  });

  describe("a job with no worker left always ends", () => {
    for (const [name, start] of [
      ["worker died mid-step", async (queue) => void (await (await claim(queue)).start(steps.notes))],
      ["worker stopped cleanly", async (queue) => (await claim(queue)).release()],
      ["no worker ever came", async () => {}],
    ] as [string, (queue: Queue) => Promise<void>][]) {
      test(name, async () => {
        const queue = await seeded();
        queue.stuckAfterMs = 100;
        await start(queue);

        // Only the API is left. Polling alone has to end the job.
        await sleep(400);
        const view = await queue.get(testId, "neet");
        assert.equal(view.status, "failed");
        assert.match(view.error, /^[^{]+$/);
        assert.ok(view.steps.every((step) => step.status !== "pending" && step.status !== "running"));

        // Try again starts it afresh, and the clock with it.
        queue.stuckAfterMs = 60_000;
        assert.equal((await queue.retry(testId, "neet")).status, "queued");
      });
    }
  });

  test("a stuck step goes back to free while only the API is watching", async () => {
    const queue = await seeded();
    queue.stuckAfterMs = 500;
    await (await claim(queue)).start(steps.notes);
    await sleep(600);
    const view = await queue.get(testId, "neet");
    assert.deepEqual([view.status, view.steps[1].status], ["queued", "pending"]);
  });

  test("a step past its attempts fails without a worker", async () => {
    const queue = await seeded();
    queue.stuckAfterMs = 500;
    await (await claim(queue)).start(steps.notes);
    await queue.db.query(`UPDATE job_steps SET attempts = 3 WHERE name = 'notes'`);
    await sleep(600);
    const step = (await queue.get(testId, "neet")).steps[1];
    assert.equal(step.status, "failed");
    assert.notEqual(step.error, "");
  });

  describe("retry only runs failed steps", () => {
    for (const [failing, status, calls] of [
      ["flashcards", "partial", { notes: 1, flashcards: 2, quiz: 1 }],
      ["quiz", "partial", { notes: 1, flashcards: 1, quiz: 2 }],
      ["notes", "failed", { notes: 2, flashcards: 1, quiz: 1 }],
    ] as const) {
      test(failing, async () => {
        const queue = await seeded();
        const fake = await FakeGemini.start();
        fake.failing = { [failing]: [500, "failed"] };
        await runNext(queue, fake.gemini);
        let view = await queue.get(testId, "neet");
        assert.equal(view.status, status);
        if (status === "failed") {
          assert.equal(view.note, null);
          assert.notEqual(view.error, "");
        } else {
          assert.deepEqual(view.note?.failed_steps, [failing]);
        }

        fake.failing = {};
        assert.equal((await queue.retry(testId, "neet")).status, "queued");
        await runNext(queue, fake.gemini);
        view = await queue.get(testId, "neet");
        assert.deepEqual([view.status, view.note?.flashcards.length, view.note?.quiz.length, view.note?.failed_steps], ["done", 10, 5, []]);
        assert.deepEqual(fake.calls, calls);
      });
    }
  });

  test("a reused video makes no AI calls", async () => {
    const queue = await seeded();
    const fake = await FakeGemini.start();
    await runNext(queue, fake.gemini);
    const view = await queue.enqueue(testId, "neet");
    assert.equal(view.status, "done");
    assert.ok(view.note);
    assert.equal(await queue.claim(), undefined);
    assert.equal(fake.total, 3);
  });

  test("a new prompt version runs only that step", async () => {
    const queue = await seeded();
    const fake = await FakeGemini.start();
    await runNext(queue, fake.gemini);
    await queue.db.query(`UPDATE job_steps SET prompt_version = 'older' WHERE name = 'quiz'`);
    assert.equal((await queue.enqueue(testId, "neet")).status, "queued");
    await runNext(queue, fake.gemini);
    assert.deepEqual(fake.calls, { notes: 1, flashcards: 1, quiz: 2 });
    const { rows } = await queue.db.query<{ prompt_version: string }>(`SELECT prompt_version FROM job_steps WHERE name = 'quiz'`);
    assert.equal(rows[0].prompt_version, steps.quiz.version);
  });

  test("the note shows before the other steps finish", async () => {
    const queue = await seeded();
    const job = await claim(queue);
    await job.start(steps.notes);
    await job.done(steps.notes, { title: "Immunity" }, new Usage());
    const view = await queue.get(testId, "neet");
    assert.deepEqual([view.status, view.note?.title], ["running", "Immunity"]);
    assert.deepEqual([view.note?.flashcards, view.note?.quiz, view.note?.failed_steps], [[], [], []]);
  });

  test("a used-up daily quota fails the step plainly with one call", async () => {
    const queue = await seeded();
    const fake = await FakeGemini.start();
    fake.failing = { notes: [429, `{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}`] };
    await runNext(queue, fake.gemini);
    const view = await queue.get(testId, "neet");
    assert.equal(view.status, "failed");
    assert.match(view.error, /^[^{]*tomorrow[^{]*$/);
    assert.deepEqual(fake.calls, { notes: 1, flashcards: 1, quiz: 1 });
  });

  test("shutdown frees the step and a new worker carries on", async () => {
    const queue = await seeded();
    const fake = await FakeGemini.start();
    const stop = new AbortController();

    // The notes step finishes, then Ctrl+C arrives in the middle of flashcards.
    const notes = Promise.withResolvers<void>();
    fake.hold = notes.promise;
    const run = runNext(queue, fake.gemini, stop.signal);
    await waitFor(() => fake.calls.notes === 1);
    fake.hold = new Promise(() => {});
    notes.resolve();
    await waitFor(() => fake.calls.flashcards === 1);
    stop.abort();
    await run;

    assert.equal((await stepOf(queue, testId, "notes")).status, "done");
    const flashcards = await stepOf(queue, testId, "flashcards");
    assert.deepEqual([flashcards.status, flashcards.error], ["pending", ""]);

    // No waiting for the timeout: a clean stop lets go of the job.
    fake.hold = undefined;
    assert.equal(await runNext(queue, fake.gemini), true);
    assert.deepEqual(fake.calls, { notes: 1, flashcards: 2, quiz: 1 });
    assert.equal((await queue.get(testId, "neet")).status, "done");
  });

  test("a captions failure fails every step and retries them all", async () => {
    const queue = await testQueue();
    await queue.enqueue(testId, "neet");
    const fake = await FakeGemini.start();
    const path = process.env.PATH;
    process.env.PATH = ""; // yt-dlp can't start, so nothing reaches YouTube
    try {
      await runNext(queue, fake.gemini);
    } finally {
      process.env.PATH = path;
    }
    const view = await queue.get(testId, "neet");
    assert.deepEqual([view.status, view.note], ["failed", null]);
    for (const step of view.steps) {
      assert.deepEqual([step.status, step.error], ["failed", "We couldn't read this video from YouTube. Please try again."]);
    }
    assert.equal(fake.total, 0);
    const retried = await queue.retry(testId, "neet");
    assert.ok(retried.status === "queued" && retried.steps.every((step) => step.status === "pending"));
  });

  test("an unknown video", async () => {
    const queue = await testQueue();
    await assert.rejects(queue.get(testId, "neet"), { code: "not-found" });
    await assert.rejects(queue.retry(testId, "neet"), { code: "not-found" });
  });
});
