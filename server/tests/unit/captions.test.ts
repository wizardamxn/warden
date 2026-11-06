import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { chooseCaptions, parseJson3 } from "../../src/pipeline/captions/captions.js";
import { cleanLines, formatLines, type Line } from "../../src/pipeline/captions/transcript.js";
import { videoIdOf } from "../../src/pipeline/captions/video-id.js";

const id = "VjnHhmST8GY";

describe("video ID", () => {
  for (const link of [
    `https://www.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/watch?v=${id}&t=120s&list=PLabc`,
    `https://youtube.com/watch?v=${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `http://www.youtube.com/watch?v=${id}`,
    `www.youtube.com/watch?v=${id}`,
    `  https://www.youtube.com/watch?v=${id}  `,
    `https://youtu.be/${id}`,
    `https://youtu.be/${id}?si=abc`,
    `HTTPS://YOUTU.BE/${id}/`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}`,
    `https://www.youtube.com/embed/${id}`,
  ]) {
    test(link, () => assert.equal(videoIdOf(link), id));
  }
  for (const link of [
    "",
    "not a link",
    id,
    `https://example.com/watch?v=${id}`,
    `https://youtube.com.evil.com/watch?v=${id}`,
    "https://www.youtube.com/",
    "https://www.youtube.com/watch",
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/watch?v=--exec=calc",
    "https://www.youtube.com/playlist?list=PLabc",
    "https://www.youtube.com/@PhysicsWallah",
    "https://youtu.be/%E0%A4%A",
    `ftp://youtube.com/watch?v=${id}`,
  ]) {
    test(`refuses "${link}"`, () => assert.throws(() => videoIdOf(link), { code: "bad-link" }));
  }
});

describe("choosing captions", () => {
  const keys = (...names: string[]) => Object.fromEntries(names.map((name) => [name, null]));
  for (const [name, info, want] of [
    ["manual English beats everything", { subtitles: keys("hi", "en-IN"), automatic_captions: keys("hi-orig") }, { lang: "en-IN", source: "captions" }],
    ["manual Hindi", { subtitles: keys("hi"), automatic_captions: keys("en-orig") }, { lang: "hi", source: "captions" }],
    ["spoken Hindi, not its English translation", { language: "hi", automatic_captions: keys("en", "hi", "hi-orig", "ta") }, { lang: "hi-orig", source: "auto-captions" }],
    ["spoken English", { language: "en", automatic_captions: keys("en", "en-orig", "hi") }, { lang: "en-orig", source: "auto-captions" }],
    ["no -orig, uses the video's language", { language: "en-US", automatic_captions: keys("en-US", "hi") }, { lang: "en-US", source: "auto-captions" }],
    ["another language only has translations for us", { language: "ta", automatic_captions: keys("en", "hi", "ta-orig") }, undefined],
    ["no captions at all", {}, undefined],
  ] as const) {
    test(name, () => assert.deepEqual(chooseCaptions(info), want));
  }
});

test("json3", () => {
  const data = `{"events":[
    {"tStartMs":0,"dDurationMs":4234920,"id":1},
    {"tStartMs":80,"segs":[{"utf8":"So"},{"utf8":" first","tOffsetMs":119}]},
    {"tStartMs":1910,"aAppend":1,"segs":[{"utf8":"\\n"}]},
    {"tStartMs":61920,"segs":[{"utf8":"antigen"}]}
  ]}`;
  assert.deepEqual(parseJson3(data), [
    { StartSeconds: 0, Text: "So first" },
    { StartSeconds: 1, Text: "\n" },
    { StartSeconds: 61, Text: "antigen" },
  ]);
  assert.throws(() => parseJson3("not json"), /read captions/);
});

describe("cleaning lines", () => {
  const lines = (...pairs: [number, string][]): Line[] => pairs.map(([StartSeconds, Text]) => ({ StartSeconds, Text }));
  for (const [name, given, want] of [
    ["drops lines with nothing in them", lines([1, "\n"], [2, "immunity"], [3, "   "], [4, ""]), lines([2, "immunity"])],
    ["trims the ends and squeezes the middle", lines([5, "  T  cells\nand   B cells \n"]), lines([5, "T cells and B cells"])],
    ["drops a repeat, keeping the first time", lines([10, "antigen"], [12, "antigen"], [14, "antibody"]), lines([10, "antigen"], [14, "antibody"])],
    ["spots a repeat across an empty line", lines([10, "antigen"], [11, "\n"], [12, " antigen "]), lines([10, "antigen"])],
    ["keeps a repeat further on", lines([10, "theek hai"], [20, "antigen"], [30, "theek hai"]), lines([10, "theek hai"], [20, "antigen"], [30, "theek hai"])],
    ["nothing", [], []],
  ] as [string, Line[], Line[]][]) {
    test(name, () => assert.deepEqual(cleanLines(given), want));
  }

  test("formatting uses plain seconds", () => {
    assert.equal(formatLines([]), "");
    assert.equal(formatLines(lines([0, "hello"], [65, "two"], [3940, "antibody"])), "[0] hello\n[65] two\n[3940] antibody\n");
  });

  // A small file in the same shape YouTube really sends: every line of speech
  // is followed by an event holding only a newline.
  test("saved captions become a transcript", () => {
    const data = readFileSync("tests/unit/testdata/sample.json3", "utf8");
    assert.equal(formatLines(cleanLines(parseJson3(data))), "[0] so today we start immunity\n[4] antigen ko pehchanta hai\n[70] B cells make antibodies\n");
  });
});
