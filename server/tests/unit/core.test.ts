import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";

import pg from "pg";

import { connectionString, openDatabase } from "../../src/core/database.js";
import { hasCode, KnownError } from "../../src/core/known-error.js";
import { addLogFields, captureLog, log, withLog } from "../../src/core/log.js";
import { loadSettings, requireSettings } from "../../src/core/settings.js";
import { firstChars, randomText, words } from "../../src/core/text.js";
import { testSettings } from "../helpers.js";

const dir = mkdtempSync(join(tmpdir(), "warden-test-"));
function envFile(content: string): string {
  const path = join(dir, ".env");
  writeFileSync(path, content);
  return path;
}

const names = ["GEMINI_API_KEY", "DATABASE_URL", "API_ADDR", "WEB_ORIGIN", "LOG_LEVEL", "TOTAL_DAILY_CAP", "SAMPLE_VIDEO_ID", "YTDLP_COOKIES"];

describe("settings", () => {
  beforeEach(() => names.forEach((name) => delete process.env[name]));

  for (const [name, file, realEnv, want] of [
    ["plain line", "GEMINI_API_KEY=abc\n", "", "abc"],
    ["windows line endings", "# my key\r\nGEMINI_API_KEY=abc\r\n", "", "abc"],
    ["quotes", `GEMINI_API_KEY="abc"`, "", "abc"],
    ["notepad byte-order mark", "\uFEFFGEMINI_API_KEY=abc", "", "abc"],
    ["value holds an equals sign", "GEMINI_API_KEY=ab=c", "", "ab=c"],
    ["real environment wins", "GEMINI_API_KEY=abc", "real", "real"],
    ["key missing", "OTHER=abc", "", ""],
  ]) {
    test(name, () => {
      process.env.GEMINI_API_KEY = realEnv;
      assert.equal(loadSettings(envFile(file)).geminiKey, want);
    });
  }

  test("no file", () => {
    process.env.GEMINI_API_KEY = "real";
    assert.equal(loadSettings(join(dir, "missing.env")).geminiKey, "real");
  });

  test("a line with no = is refused without showing it", () => {
    assert.throws(() => loadSettings(envFile("A=b\nhunter2")), (error: Error) => /line 2/.test(error.message) && !error.message.includes("hunter2"));
  });

  test("defaults", () => {
    assert.deepEqual(loadSettings(envFile("")), {
      geminiKey: "", databaseUrl: "", apiAddr: "127.0.0.1:8080", webOrigin: "http://127.0.0.1:3000", logLevel: "info",
      totalDailyCap: 0, sampleVideoId: "", ytDlpCookies: "",
    });
  });

  test("reads every setting", () => {
    process.env.WEB_ORIGIN = "https://warden.example/";
    const file = "GEMINI_API_KEY=k\nDATABASE_URL=postgres://a\nAPI_ADDR=127.0.0.1:9\nLOG_LEVEL=debug\nWEB_ORIGIN=https://file.example\nTOTAL_DAILY_CAP=40\nSAMPLE_VIDEO_ID=k7Zb1iOV-ys\nYTDLP_COOKIES=c.txt\n";
    assert.deepEqual(loadSettings(envFile(file)), {
      geminiKey: "k", databaseUrl: "postgres://a", apiAddr: "127.0.0.1:9", webOrigin: "https://warden.example", logLevel: "debug",
      totalDailyCap: 40, sampleVideoId: "k7Zb1iOV-ys", ytDlpCookies: "c.txt",
    });
  });

  for (const value of ["-1", "ten", "2.5"]) {
    test(`refuses a total cap of ${value}`, () => {
      process.env.TOTAL_DAILY_CAP = value;
      assert.throws(() => loadSettings(envFile("")), /TOTAL_DAILY_CAP/);
    });
  }

  test("refuses an unknown log level", () => {
    process.env.LOG_LEVEL = "loud";
    assert.throws(() => loadSettings(envFile("")), /LOG_LEVEL/);
  });

  test("names what is missing without values", () => {
    const databaseUrl = "postgres://user:hunter2@host/db";
    const check = (settings: object) => () => requireSettings({ ...testSettings, ...settings }, "DATABASE_URL", "GEMINI_API_KEY");
    assert.doesNotThrow(check({ databaseUrl, geminiKey: "secret" }));
    assert.throws(check({ geminiKey: "secret" }), { message: "DATABASE_URL not set, add to server/.env" });
    assert.throws(check({ databaseUrl }), { message: "GEMINI_API_KEY not set, add to server/.env" });
    assert.throws(check({}), { message: "DATABASE_URL and GEMINI_API_KEY not set, add to server/.env" });
  });
});

describe("database URL", () => {
  test("a bad one is refused without showing the password", async () => {
    for (const url of ["postgres://user:hunter2@host:notaport/db", "mysql://user:hunter2@host/db", "hunter2"]) {
      await assert.rejects(openDatabase(url), (error: Error) => !error.stack!.includes("hunter2") && error.cause === undefined);
    }
  });

  test("sslmode=require encrypts without checking Supabase's own certificate", () => {
    const client = new pg.Client(connectionString("postgres://u:p%40ss@db.example:6543/postgres?sslmode=require"));
    assert.equal(client.password, "p@ss");
    assert.deepEqual((client as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl, { rejectUnauthorized: false });
  });

  test("sslmode=verify-full still checks it", () => {
    const client = new pg.Client(connectionString("postgres://u:p@db.example/postgres?sslmode=verify-full"));
    assert.notEqual((client as unknown as { connectionParameters: { ssl: { rejectUnauthorized?: boolean } } }).connectionParameters.ssl.rejectUnauthorized, false);
  });
});

describe("log", () => {
  const captured = (work: () => void): string => {
    let out = "";
    const restore = captureLog((line) => (out += line));
    work();
    restore();
    return out;
  };

  test("carries fields from the work around it", () => {
    const out = captured(() => withLog({ video_id: "abc" }, () => withLog({ step: "notes" }, () => log.info("step started"))));
    assert.match(out, /^time=\d\d:\d\d:\d\d\.\d{3} level=INFO msg="step started" video_id=abc step=notes\n$/);
  });

  test("fields added later stay inside that work", () => {
    const out = captured(() => {
      withLog({}, () => {
        addLogFields({ user_id: 7 });
        log.info("inside");
      });
      log.info("outside");
    });
    assert.match(out, /msg=inside user_id=7\n.*msg=outside\n/);
  });

  test("a value can't fake another line or field", () => {
    assert.match(captured(() => log.info("x", { reason: new Error("a\nlevel=INFO") })), /reason="a\\nlevel=INFO"\n$/);
  });

  test("leaves out lines below the level", () => {
    assert.equal(captured(() => log.debug("quiet")), "");
  });
});

test("text helpers", () => {
  assert.deepEqual(words("  T\u00a0cells\nand \u2003 B "), ["T", "cells", "and", "B"]);
  assert.equal(firstChars("हैbc", 3), "हैb...");
  assert.equal(firstChars("abc", 3), "abc");
  assert.match(randomText(), /^[A-Z2-7]{26}$/);
  assert.notEqual(randomText(), randomText());
});

test("an error's code is found through its causes", () => {
  const error = new Error("outer", { cause: new KnownError("no-captions", "inner") });
  assert.ok(hasCode(error, "no-captions"));
  assert.ok(!hasCode(error, "busy"));
  assert.ok(!hasCode("text", "busy"));
});
