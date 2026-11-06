import assert from "node:assert/strict";
import { request } from "node:http";
import { before, describe, test } from "node:test";

import { clientIp, cookieOptions, maxBodyBytes } from "../../src/api/requests.js";
import { captureLog, setupLog } from "../../src/core/log.js";
import { FakeGemini, testId } from "../helpers.js";
import { Browser, needsPostgres, password, runNext, seedCaptions, startApi, testQueue } from "./setup.js";

const local = "http://127.0.0.1:3000";

test("the session cookie is HTTPS only, except on this computer", () => {
  for (const [host, secure] of [["127.0.0.1:8080", false], ["localhost:8080", false], ["api.warden.example", true], ["localhost.evil.example", true]] as const) {
    assert.deepEqual(cookieOptions(host), { path: "/", httpOnly: true, sameSite: "lax", secure }, host);
  }
});

test("the caller's address", () => {
  for (const [name, remote, header, want] of [
    ["direct", "203.0.113.5", undefined, "203.0.113.5"],
    ["a stranger can't pick their address", "203.0.113.5", "198.51.100.1", "203.0.113.5"],
    ["through the tunnel", "127.0.0.1", "198.51.100.1", "198.51.100.1"],
    ["through the tunnel, on a socket that takes IPv6 too", "::ffff:127.0.0.1", "198.51.100.1", "198.51.100.1"],
    ["through the tunnel over IPv6", "::1", "2001:db8::1", "2001:db8::1"],
    ["tunnel header that isn't an address", "127.0.0.1", "nonsense", "127.0.0.1"],
  ] as const) {
    assert.equal(clientIp(remote, header), want, name);
  }
});

describe("API", needsPostgres, () => {
  let api = "";
  before(async () => {
    api = await startApi(await testQueue());
  });

  test("health", async () => {
    const response = await fetch(`${api}/healthz`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), `{"ok":true}`);
    assert.match(response.headers.get("X-Request-ID") ?? "", /^[A-Z2-7]{12}$/);
    assert.equal(response.headers.get("X-Powered-By"), null);
  });

  for (const [method, path] of [
    ["GET", "/v1/me"],
    ["PATCH", "/v1/me"],
    ["POST", "/v1/notes"],
    ["GET", `/v1/notes/${testId}`],
    ["POST", `/v1/notes/${testId}/retry`],
    ["GET", "/v1/library"],
    ["GET", "/v1/revise"],
  ]) {
    test(`${method} ${path} needs a login`, async () => {
      // Even with a body the route would refuse: the login is checked first.
      const { code, body } = await new Browser(api).send(method, path, method === "GET" ? undefined : "x".repeat(maxBodyBytes + 1));
      assert.deepEqual([code, body], [401, { error: "Log in to continue." }]);
    });
  }

  for (const [name, body, want] of [
    ["not json", "hello", "Send an email, a password and a template."],
    ["too big", { email: "a".repeat(maxBodyBytes) }, "Send an email, a password and a template."],
    ["wrong type", { email: 5 }, "Send an email, a password and a template."],
    ["a list", "[]", "Send an email, a password and a template."],
    ["no email", { password, template: "neet" }, "Enter a real email address."],
    ["not an email", { email: "student", password, template: "neet" }, "Enter a real email address."],
    ["short password", { email: "a@b.com", password: "1234567", template: "neet" }, "Use a password of 8 to 128 characters."],
    ["long password", { email: "a@b.com", password: "a".repeat(129), template: "neet" }, "Use a password of 8 to 128 characters."],
    ["unknown template", { email: "a@b.com", password, template: "jee" }, "Pick NEET or General."],
    ["no template", { email: "a@b.com", password }, "Pick NEET or General."],
  ] as const) {
    test(`signup refuses: ${name}`, async () => {
      const browser = new Browser(api);
      const answer = await browser.send("POST", "/v1/auth/signup", body);
      assert.deepEqual([answer.code, answer.body, browser.setCookie], [400, { error: want }, ""]);
    });
  }

  test("logout without a session clears the cookie", async () => {
    const browser = new Browser(api);
    assert.equal((await browser.send("POST", "/v1/auth/logout")).code, 204);
    assert.match(browser.setCookie, /^warden_session=;.*Max-Age=0/);
  });

  test("no sample lecture", async () => {
    assert.deepEqual(await new Browser(api).send("GET", "/v1/sample"), { code: 404, body: { error: "There's no sample lecture yet." } });
  });

  test("an unknown route or a broken address answers a plain sentence", async () => {
    assert.deepEqual(await new Browser(api).send("GET", "/v1/nothing"), { code: 404, body: { error: "There's nothing here." } });
    const student = await Browser.signUp(api, "broken@example.com");
    assert.deepEqual(await student.send("GET", "/v1/notes/%E0%A4%A"), { code: 400, body: { error: "There's nothing here." } });
  });

  test("the log line has the request ID and never the password or token", async () => {
    let out = "";
    setupLog("debug");
    const restore = captureLog((line) => (out += line));
    const student = await Browser.signUp(api, "logged@example.com");
    await student.me();
    await new Promise((resolve) => setTimeout(resolve, 50));
    restore();
    setupLog("error");
    assert.match(out, /msg=request request_id=[A-Z2-7]{12} method=POST path=\/v1\/auth\/signup status=201 duration=/);
    for (const secret of [password, student.cookie, "logged@example.com"]) assert.ok(!out.includes(secret), secret);
  });

  describe("other sites", () => {
    let production = "";
    before(async () => {
      production = await startApi(await testQueue(), { webOrigin: "https://warden.example" });
    });
    for (const [name, isProduction, origin, code] of [
      ["local website", false, local, 204],
      ["local website on localhost", false, "http://localhost:3000", 204],
      ["other site", false, "https://evil.example", 403],
      ["production website", true, "https://warden.example", 204],
      ["localhost in production", true, "http://localhost:3000", 403],
    ] as const) {
      test(name, async () => {
        const response = await fetch(`${isProduction ? production : api}/v1/me`, { method: "OPTIONS", headers: { Origin: origin } });
        const allowed = code === 204;
        assert.equal(response.status, code);
        assert.equal(response.headers.get("Access-Control-Allow-Origin"), allowed ? origin : null);
        assert.equal(response.headers.get("Access-Control-Allow-Credentials"), allowed ? "true" : null);
        assert.equal(response.headers.get("Access-Control-Allow-Methods"), allowed ? "GET, POST, PATCH, OPTIONS" : null);
        assert.equal(response.headers.get("Vary"), "Origin");
      });
    }

    // A plain form-style post skips the browser's preflight, so this must be refused outright.
    for (const path of ["/v1/notes", "/v1/auth/login", "/v1/auth/signup"]) {
      test(`cannot post to ${path}`, async () => {
        const response = await fetch(api + path, { method: "POST", headers: { Origin: "https://evil.example" }, body: "{}" });
        assert.equal(response.status, 403);
      });
    }
  });

  test("a body that never ends is answered and cut off", async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const endless = request(`${api}/v1/auth/login`, { method: "POST" }, (response) => {
        response.resume().on("close", () => resolve(response.statusCode));
      });
      endless.on("error", reject);
      endless.write("x".repeat(maxBodyBytes + 1));
    });
    assert.equal(status, 400);
  });

  for (const [name, body] of [
    ["not a youtube link", { url: "https://example.com/video" }],
    ["no link", {}],
    ["not json", "hello"],
    ["empty", ""],
    ["too big", { url: "a".repeat(maxBodyBytes) }],
  ] as const) {
    test(`a new note refuses: ${name}`, async () => {
      const student = await Browser.signUp(api, `${name.replaceAll(" ", ".")}@example.com`);
      const answer = await student.send("POST", "/v1/notes", body);
      assert.equal(answer.code, 400);
      assert.match(answer.body.error, /YouTube/);
      assert.equal((await student.me()).notes_today, 0);
    });
  }
});

test("a note from link to finished", needsPostgres, async () => {
  const queue = await testQueue();
  const fake = await FakeGemini.start();
  const student = await Browser.signUp(await startApi(queue), "student@example.com");

  const missing = { code: 404, body: { error: "We don't have a note for this video." } };
  assert.deepEqual(await student.send("GET", `/v1/notes/${testId}`), missing);
  assert.deepEqual(await student.send("POST", `/v1/notes/${testId}/retry`), missing);

  // First request: queued, nothing ready.
  assert.deepEqual(await student.add(testId), {
    code: 202,
    body: {
      video_id: testId,
      status: "queued",
      steps: ["captions", "notes", "flashcards", "quiz"].map((name) => ({ name, status: "pending", error: "" })),
      note: null,
      error: "",
    },
  });

  // The worker's part, with a failure.
  await seedCaptions(queue, testId);
  fake.failing = { quiz: [500, `{"error":{"message":"raw gemini text"}}`] };
  await runNext(queue, fake.gemini);
  let { code, body } = await student.send("GET", `/v1/notes/${testId}`);
  assert.deepEqual([code, body.status, body.error, body.note?.failed_steps, body.note?.template], [200, "partial", "", ["quiz"], "neet"]);
  assert.equal(body.steps[3].error, "Something went wrong making the quiz. Please try again.");

  // Retry queues only the failed step.
  fake.failing = {};
  ({ code, body } = await student.send("POST", `/v1/notes/${testId}/retry`));
  assert.deepEqual([code, body.status, body.steps.map((step) => step.status)], [202, "queued", ["done", "done", "done", "pending"]]);
  await runNext(queue, fake.gemini);

  // A finished video answers 200 straight away, with no AI calls.
  ({ code, body } = await student.add(testId));
  assert.deepEqual([code, body.status, body.note?.quiz.length], [200, "done", 5]);
  assert.ok(!student.text.includes("null"), "no field may be null once a note exists");
  assert.equal(await queue.claim(), undefined);
  assert.deepEqual(fake.calls, { notes: 1, flashcards: 1, quiz: 2 });
});
