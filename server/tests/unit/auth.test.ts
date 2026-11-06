import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { cleanEmail, hashToken } from "../../src/auth/accounts.service.js";
import { checkPassword, hashPassword } from "../../src/auth/password.js";
import { Throttle, throttleSweepAt, throttleWindowMs, triesPerEmail, triesPerIp } from "../../src/auth/throttle.js";

test("password hash", async () => {
  const hash = await hashPassword("correct horse");
  assert.match(hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[^$=]{22}\$[^$=]{43}$/);
  assert.notEqual(await hashPassword("correct horse"), hash, "two hashes of one password must differ by their salt");
  for (const [name, stored, password, want] of [
    ["right password", hash, "correct horse", true],
    ["wrong password", hash, "correct horsf", false],
    ["empty password", hash, "", false],
    ["not a hash", "plain text", "correct horse", false],
    ["other algorithm", hash.replace("argon2id", "argon2i"), "correct horse", false],
    ["zero passes", hash.replace("t=2", "t=0"), "correct horse", false],
    ["broken salt", hash.replace("p=1$", "p=1$!!"), "correct horse", false],
  ] as const) {
    assert.equal(await checkPassword(stored, password), want, name);
  }
});

// Made by the server this one replaced. Students' passwords from then must keep working.
test("a password hashed by the first version of the server still works", async () => {
  const hash = "$argon2id$v=19$m=19456,t=2,p=1$iUhXfgur9t9HIa/mILTG2w$1VOFcgeAiRvenOdcPlJiNC4Cqtrz+MROdxE27IJFO84";
  assert.equal(await checkPassword(hash, "correct horse बैटरी"), true);
  assert.equal(await checkPassword(hash, "correct horse"), false);
});

describe("clean email", () => {
  for (const [raw, want] of [
    ["  Student@Example.COM ", "student@example.com"],
    ["a.b+c@school.ac.in", "a.b+c@school.ac.in"],
    ["o'x@c.com", "o'x@c.com"],
    ["ü@c.com", "ü@c.com"],
    ["a@b_c.com", "a@b_c.com"],
  ]) {
    test(raw, () => assert.equal(cleanEmail(raw), want));
  }
  for (const raw of ["", "student", "@example.com", "a@localhost", "Student <a@b.com>", "<a@b.com>", "a@b.com, c@d.com", "a..b@c.com", ".a@c.com",
    "a.@c.com", "a@b..com", "a@.com", "a@b.com.", "a b@c.com", "a@b c.com", "a@b@c.com", "a(x)@c.com", "a".repeat(250) + "@b.com"]) {
    test(`refuses ${raw.slice(0, 30)}`, () => assert.throws(() => cleanEmail(raw), { code: "bad-email" }));
  }
});

test("a token's hash is not the token", () => {
  assert.equal(hashToken("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("throttle", () => {
  let now = Date.UTC(2026, 10, 8, 10);
  const throttle = new Throttle(() => now);
  for (let i = 0; i < triesPerEmail; i++) {
    assert.ok(throttle.allowed("a@b.com", "1.1.1.1"), "blocked too early");
    throttle.failed("a@b.com", "1.1.1.1");
  }
  assert.ok(!throttle.allowed("a@b.com", "2.2.2.2"), "the email should be blocked from any address");
  assert.ok(throttle.allowed("c@d.com", "1.1.1.1"), "the address isn't at its limit yet");

  for (let i = 0; i < triesPerIp; i++) throttle.failed(`x${i}@b.com`, "3.3.3.3");
  assert.ok(!throttle.allowed("new@b.com", "3.3.3.3"), "the address should be blocked for any email");

  now += throttleWindowMs;
  assert.ok(throttle.allowed("a@b.com", "3.3.3.3"), "the window has passed");
  throttle.failed("a@b.com", "1.1.1.1");
  assert.equal(throttle.tries.get("email:a@b.com")?.failures, 1, "a new window starts from one");
});

test("throttle sweeps old entries", () => {
  let now = 0;
  const throttle = new Throttle(() => now);
  for (let i = 0; i < throttleSweepAt; i++) throttle.tries.set(`k${i}`, { start: now, failures: 1 });
  now += throttleWindowMs;
  throttle.failed("a@b.com", "1.1.1.1");
  assert.equal(throttle.tries.size, 2);
});
