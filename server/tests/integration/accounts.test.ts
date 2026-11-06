import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { readNote } from "../../src/notes/note.js";
import { FakeGemini, testId } from "../helpers.js";
import { Browser, needsPostgres, password, runNext, seedCaptions, seedVideo, startApi, testQueue, video } from "./setup.js";

describe("accounts", needsPostgres, () => {
  test("signup, login and logout", async () => {
    const queue = await testQueue();
    const api = await startApi(queue);

    // Signup sets the cookie and answers with the user.
    const b = new Browser(api);
    const signup = await b.send("POST", "/v1/auth/signup", { email: "  Student@Example.com ", password, template: "general" });
    const user = { id: 1, email: "student@example.com", template: "general", notes_today: 0, daily_limit: 3 };
    assert.deepEqual(signup, { code: 201, body: { user } });
    for (const want of [/^warden_session=[A-Z2-7]{26};/, /Path=\/(;|$)/, /Max-Age=2592000/, /HttpOnly/, /SameSite=Lax/]) assert.match(b.setCookie, want);
    assert.doesNotMatch(b.setCookie, /Secure/, "on 127.0.0.1 the cookie can't be Secure");
    assert.deepEqual(await b.me(), user);

    // Only the token's hash is stored, and the password only as argon2id.
    const token = b.cookie;
    const sessions = await queue.db.query<{ token_hash: string }>("SELECT token_hash FROM sessions");
    assert.deepEqual(sessions.rows, [{ token_hash: createHash("sha256").update(token).digest("hex") }]);
    const users = await queue.db.query<{ password_hash: string }>("SELECT password_hash FROM users");
    assert.match(users.rows[0].password_hash, /^\$argon2id\$/);

    // The same email, in any case, can't sign up twice.
    const other = new Browser(api);
    const second = await other.send("POST", "/v1/auth/signup", { email: "STUDENT@example.com", password, template: "neet" });
    assert.deepEqual([second.code, second.body.error, other.cookie], [409, "This email already has an account. Log in instead.", ""]);

    // Logout ends the session on the server, not only in the browser.
    assert.equal((await b.send("POST", "/v1/auth/logout")).code, 204);
    assert.equal(b.cookie, "");
    b.cookie = token;
    assert.deepEqual(await b.send("GET", "/v1/me"), { code: 401, body: { error: "Log in to continue." } });

    // Login, with the email in any case and spacing.
    const login = await b.send("POST", "/v1/auth/login", { email: "STUDENT@example.com ", password });
    assert.deepEqual(login, { code: 200, body: { user } });
    assert.notEqual(b.cookie, token);

    // A session past its 30 days ends, and a made-up token is nobody's.
    await queue.db.query("UPDATE sessions SET expires_at = now() - interval '1 second'");
    assert.equal((await b.send("GET", "/v1/me")).code, 401);
    b.cookie = "A".repeat(26);
    assert.equal((await b.send("GET", "/v1/me")).code, 401);
  });

  test("wrong passwords and throttling", async () => {
    const api = await startApi(await testQueue());
    await Browser.signUp(api, "student@example.com");
    const login = (b: Browser, email: string, pass: string) => b.send("POST", "/v1/auth/login", { email, password: pass });
    const wrong = { code: 401, body: { error: "Wrong email or password." } };

    // A wrong password and an unknown email look the same.
    const b = new Browser(api);
    b.ip = "198.51.100.1";
    assert.deepEqual(await login(b, "student@example.com", "wrong password"), wrong);
    assert.deepEqual(await login(b, "nobody@example.com", password), wrong);

    // 5 wrong passwords for one email, from anywhere, block that email, even with
    // the right password. One was above.
    for (let i = 0; i < 4; i++) {
      b.ip = `198.51.100.${10 + i}`;
      assert.deepEqual(await login(b, "student@example.com", "wrong password"), wrong);
    }
    const blocked = await login(b, "student@example.com", password);
    assert.deepEqual(blocked, { code: 429, body: { error: "Too many wrong passwords. Please wait 15 minutes and try again." } });
    assert.equal(b.cookie, "", "a blocked login must not set a session");

    // 20 wrong passwords from one address block it, for any email.
    const attacker = new Browser(api);
    attacker.ip = "203.0.113.9";
    for (let i = 0; i < 20; i++) assert.equal((await login(attacker, `guess${i}@example.com`, "wrong password")).code, 401);
    await Browser.signUp(api, "other@example.com");
    assert.equal((await login(attacker, "other@example.com", password)).code, 429);
    // Someone else is not blocked by it.
    const friend = new Browser(api);
    friend.ip = "203.0.113.10";
    assert.equal((await login(friend, "other@example.com", password)).code, 200);
  });

  test("changing template affects only new notes", async () => {
    const queue = await testQueue();
    const student = await Browser.signUp(await startApi(queue), "student@example.com");
    const templatesOf = async (videoId: string) =>
      (await queue.db.query<{ template: string }>("SELECT template FROM jobs WHERE video_id = $1 ORDER BY id", [videoId])).rows.map((row) => row.template);
    await student.add(video(1));

    assert.deepEqual(await student.send("PATCH", "/v1/me", { template: "jee" }), { code: 400, body: { error: "Pick NEET or General." } });
    assert.equal((await student.send("PATCH", "/v1/me", "hello")).body.error, "Send a template.");
    const changed = await student.send("PATCH", "/v1/me", { template: "general" });
    assert.deepEqual([changed.code, changed.body.user.template, changed.body.user.notes_today], [200, "general", 1]);

    // The lecture added before stays NEET.
    assert.equal((await student.send("GET", `/v1/notes/${video(1)}`)).code, 200);
    assert.deepEqual(await templatesOf(video(1)), ["neet"]);
    await student.add(video(2));
    assert.deepEqual(await templatesOf(video(2)), ["general"]);

    // Added again under General, the lecture opens as the newer one.
    await student.add(video(1));
    assert.deepEqual(await templatesOf(video(1)), ["neet", "general"]);
    await queue.db.query(`UPDATE job_steps s SET status = 'failed', error = 'General one.' FROM jobs j WHERE s.job_id = j.id AND j.template = 'general'`);
    assert.equal((await student.send("GET", `/v1/notes/${video(1)}`)).body.error, "General one.");
  });
});

describe("limits", needsPostgres, () => {
  test("3 new lectures a day", async () => {
    const queue = await testQueue();
    const student = await Browser.signUp(await startApi(queue), "student@example.com");
    const notesToday = async () => (await student.me()).notes_today;

    // Another student's finished lecture still counts: every new lecture does.
    await seedVideo(queue, video(1));
    await runNext(queue, (await FakeGemini.start()).gemini);
    const reused = await student.add(video(1));
    assert.deepEqual([reused.code, reused.body.status], [200, "done"]);
    for (const i of [2, 3]) assert.equal((await student.add(video(i))).code, 202);
    assert.equal(await notesToday(), 3);

    assert.deepEqual(await student.add(video(4)), { code: 429, body: { error: "You've made 3 notes today. More tomorrow." } });
    const refused = await queue.db.query("SELECT 1 FROM jobs WHERE video_id = $1", [video(4)]);
    assert.equal(refused.rowCount, 0, "a refused lecture must not make a job");

    // A lecture already in the library opens again, and doesn't count. Neither does Try again.
    assert.equal((await student.add(video(2))).code, 202);
    await seedCaptions(queue, video(2));
    await queue.db.query(
      `UPDATE job_steps s SET status = 'failed', error = 'Plain words.' FROM jobs j WHERE s.job_id = j.id AND j.video_id = $1 AND s.name = 'notes'`,
      [video(2)],
    );
    const retry = await student.send("POST", `/v1/notes/${video(2)}/retry`);
    assert.deepEqual([retry.code, retry.body.steps[1].status], [202, "pending"]);
    assert.equal(await notesToday(), 3);

    // Yesterday's lectures don't count today, India time.
    await queue.db.query(
      `UPDATE library SET added_at = (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') - interval '1 second' WHERE video_id = $1`,
      [video(1)],
    );
    assert.equal(await notesToday(), 2);
    assert.equal((await student.add(video(4))).code, 202);
  });

  test("two quick requests at 2 of 3", async () => {
    const api = await startApi(await testQueue());
    for (let round = 0; round < 5; round++) {
      const student = await Browser.signUp(api, `student${round}@example.com`);
      await student.add(video(round * 10 + 1));
      await student.add(video(round * 10 + 2));
      const answers = await Promise.all([3, 4].map((i) => student.add(video(round * 10 + i))));
      assert.deepEqual(answers.map((answer) => answer.code).sort(), [202, 429]);
      assert.equal((await student.me()).notes_today, 3);
    }
  });

  test("many quick requests add only three", async () => {
    const student = await Browser.signUp(await startApi(await testQueue()), "student@example.com");
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => student.add(video(i))));
    assert.equal(answers.filter((answer) => answer.code === 202).length, 3);
    assert.equal((await student.me()).notes_today, 3);
  });

  test("the total cap", async () => {
    const queue = await testQueue();
    const api = await startApi(queue, { totalDailyCap: 2 });
    const first = await Browser.signUp(api, "first@example.com");
    const second = await Browser.signUp(api, "second@example.com");
    await first.add(video(1));
    await first.add(video(2));
    assert.deepEqual(await second.add(video(3)), { code: 503, body: { error: "Warden is at its limit for today. Try again tomorrow." } });
    assert.equal((await second.me()).notes_today, 0);
    // A lecture that already has a job costs nothing more, so the cap lets it through.
    assert.equal((await second.add(video(1))).code, 202);
    // The same lecture under another template is a new job, so the cap refuses it.
    await second.send("PATCH", "/v1/me", { template: "general" });
    assert.equal((await second.add(video(1))).code, 503);

    // Jobs from before today don't count.
    const newDay = () => queue.db.query("UPDATE jobs SET created_at = now() - interval '1 day'");
    await newDay();
    assert.equal((await second.add(video(3))).code, 202);

    // Many new students racing for the cap's last two places: only two get them.
    await newDay();
    const racers = await Promise.all(Array.from({ length: 8 }, (_, i) => Browser.signUp(api, `racer${i}@example.com`)));
    const answers = await Promise.all(racers.map((racer, i) => racer.add(video(10 + i))));
    assert.deepEqual(answers.map((answer) => answer.code).sort(), [202, 202, 503, 503, 503, 503, 503, 503]);
  });
});

describe("notes and library", needsPostgres, () => {
  test("one note per video and template", async () => {
    const queue = await testQueue();
    const api = await startApi(queue);
    const fake = await FakeGemini.start();
    const students = [
      { b: await Browser.signUp(api, "neet@example.com", "neet"), template: "neet", types: ["assertion-reason", "direct", "match", "statement"] },
      { b: await Browser.signUp(api, "general@example.com", "general"), template: "general", types: ["direct", "statement"] },
      { b: await Browser.signUp(api, "also@example.com", "neet"), template: "neet", types: ["assertion-reason", "direct", "match", "statement"] },
    ];
    for (const { b } of students) await b.add(testId);
    await seedCaptions(queue, testId);
    assert.deepEqual([await runNext(queue, fake.gemini), await runNext(queue, fake.gemini), await runNext(queue, fake.gemini)], [true, true, false]);

    for (const { b, template, types } of students) {
      const { body } = await b.send("GET", `/v1/notes/${testId}`);
      assert.deepEqual([body.status, body.note?.template], ["done", template]);
      assert.deepEqual([...new Set(body.note?.quiz.map((question) => question.type))].sort(), types);
    }

    // A fourth student reuses the General note with no AI calls.
    const reused = await (await Browser.signUp(api, "fourth@example.com", "general")).add(testId);
    assert.deepEqual([reused.code, reused.body.note?.template], [200, "general"]);
    assert.deepEqual(fake.calls, { notes: 2, flashcards: 2, quiz: 2 });
  });

  test("a General quiz refuses NEET types", async () => {
    const queue = await testQueue();
    const fake = await FakeGemini.start();
    fake.neetQuizOnly = true;
    const student = await Browser.signUp(await startApi(queue), "general@example.com", "general");
    await student.add(testId);
    await seedCaptions(queue, testId);
    await runNext(queue, fake.gemini);
    const { body } = await student.send("GET", `/v1/notes/${testId}`);
    assert.deepEqual([body.status, body.steps[3].status, body.note?.quiz], ["partial", "failed", []]);
    // Asked once, then once more with the problems.
    assert.deepEqual(fake.calls, { notes: 1, flashcards: 1, quiz: 2 });
  });

  test("Revise", async () => {
    const queue = await testQueue();
    const fake = await FakeGemini.start();
    const student = await Browser.signUp(await startApi(queue), "student@example.com");
    for (const i of [1, 2, 3]) {
      await student.add(video(i));
      await seedCaptions(queue, video(i));
      // video 3's flashcards fail, so it has none to show.
      if (i === 3) fake.failing = { flashcards: [500, "failed"] };
      await runNext(queue, fake.gemini);
    }
    const age = (i: number, interval: string) =>
      queue.db.query("UPDATE library SET added_at = now() - $2::interval WHERE video_id = $1", [video(i), interval]);
    await age(1, "2 days 1 hour");
    await age(2, "1 day 23 hours"); // not yet
    await age(3, "5 days");
    await student.add(video(4)); // today's, and not made yet

    let { cards } = (await student.send("GET", "/v1/revise")).body;
    assert.equal(cards.length, 10);
    const { added_at, ...first } = cards[0];
    assert.deepEqual(first, {
      video_id: video(1), title: "Immunity", template: "neet",
      question: "What is immunity, part 1?", answer: "Resistance to disease.", start_seconds: 0,
    });
    assert.match(String(added_at), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/);

    // Oldest lecture first.
    await age(2, "3 days");
    ({ cards } = (await student.send("GET", "/v1/revise")).body);
    assert.deepEqual([cards.length, cards[0].video_id, cards[10].video_id], [20, video(2), video(1)]);
  });

  test("library", async () => {
    const queue = await testQueue();
    const student = await Browser.signUp(await startApi(queue), "student@example.com");
    assert.deepEqual((await student.send("GET", "/v1/library")).body, { notes: [] });

    await student.add(video(1));
    await seedCaptions(queue, video(1));
    await runNext(queue, (await FakeGemini.start()).gemini);
    await queue.db.query("UPDATE library SET added_at = now() - interval '1 hour'");
    await student.add(video(2));
    const { notes } = (await student.send("GET", "/v1/library")).body;
    assert.deepEqual(
      notes.map(({ added_at, ...lecture }) => ({ ...lecture, dated: !Number.isNaN(Date.parse(String(added_at))) })),
      [
        { video_id: video(2), title: "", channel: "", duration_seconds: 0, template: "neet", status: "queued", dated: true },
        { video_id: video(1), title: "Immunity", channel: "Test", duration_seconds: 100, template: "neet", status: "done", dated: true },
      ],
    );
  });

  // Even knowing the video ID.
  test("students cannot see each other's library, notes or cards", async () => {
    const queue = await testQueue();
    const api = await startApi(queue);
    const alice = await Browser.signUp(api, "alice@example.com");
    const bob = await Browser.signUp(api, "bob@example.com");
    await alice.add(testId);
    await seedCaptions(queue, testId);
    await runNext(queue, (await FakeGemini.start()).gemini);
    await queue.db.query("UPDATE library SET added_at = now() - interval '3 days'");

    const missing = { code: 404, body: { error: "We don't have a note for this video." } };
    assert.deepEqual(await bob.send("GET", `/v1/notes/${testId}`), missing);
    assert.deepEqual(await bob.send("POST", `/v1/notes/${testId}/retry`), missing);
    assert.deepEqual((await bob.send("GET", "/v1/library")).body, { notes: [] });
    assert.deepEqual((await bob.send("GET", "/v1/revise")).body, { cards: [] });

    // Bob's own lecture doesn't show up for Alice either.
    await bob.add(video(9));
    assert.deepEqual((await alice.send("GET", "/v1/library")).body.notes.map((note) => note.video_id), [testId]);
    assert.deepEqual(await alice.send("GET", `/v1/notes/${video(9)}`), missing);
    assert.equal((await alice.send("GET", "/v1/revise")).body.cards.length, 10);
  });

  test("the sample lecture", async () => {
    const queue = await testQueue();
    const note = readNote(JSON.parse(readFileSync("../apps/web/fixtures/k7Zb1iOV-ys.json", "utf8")));
    await queue.saveFinished(note.video_id, "neet", note);
    // Loading it twice just replaces it.
    await queue.saveFinished(note.video_id, "neet", note);

    const api = await startApi(queue, { sampleVideoId: note.video_id });
    const guest = new Browser(api);
    const { code, body } = await guest.send("GET", "/v1/sample");
    assert.deepEqual([code, body.status], [200, "done"]);
    assert.deepEqual(body.note, { ...note, template: "neet", failed_steps: [] });
    assert.ok(!guest.text.includes("null"));

    // A student pasting the sample's link gets it at once, with no work queued.
    const pasted = await (await Browser.signUp(api, "student@example.com")).add(note.video_id);
    assert.deepEqual([pasted.code, pasted.body.status], [200, "done"]);
    assert.equal(await queue.claim(), undefined);

    // A sample ID with no job is a plain 404.
    const other = new Browser(await startApi(queue, { sampleVideoId: video(1) }));
    assert.deepEqual(await other.send("GET", "/v1/sample"), { code: 404, body: { error: "There's no sample lecture yet." } });
  });
});
