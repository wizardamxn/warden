import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readList, readObject, readText } from "../../core/json.js";
import { KnownError, messageOf } from "../../core/known-error.js";
import { cleanLines, type Line, type Transcript } from "./transcript.js";
import { videoIdOf } from "./video-id.js";

const maxDurationSeconds = 4 * 60 * 60;

/** The part of yt-dlp's JSON we use. */
export interface VideoInfo {
  title?: string | null;
  channel?: string | null;
  duration?: number | null;
  language?: string | null;
  subtitles?: Record<string, unknown> | null;
  automatic_captions?: Record<string, unknown> | null;
}

/**
 * Gets a video's details and its captions with yt-dlp. cookiesFile is a
 * Netscape-format cookies.txt from a logged-in browser: YouTube asks servers to
 * "sign in to confirm you're not a bot" without one. Empty means none.
 */
export async function fetchTranscript(link: string, cookiesFile: string, signal: AbortSignal): Promise<Transcript> {
  const id = videoIdOf(link);
  const dir = await mkdtemp(join(tmpdir(), "warden-"));
  try {
    const watchUrl = `https://www.youtube.com/watch?v=${id}`;
    const ytDlp = (...args: string[]) => runYtDlp([...(cookiesFile ? ["--cookies", cookiesFile] : []), ...args, watchUrl], signal);

    const info = JSON.parse(await ytDlp("--skip-download", "--dump-json")) as VideoInfo;
    const duration = info.duration ?? 0;
    if (duration <= 0) throw new KnownError("no-length", "video has no fixed length, it may be live");
    if (duration > maxDurationSeconds) throw new KnownError("too-long", "video is over the 4 hour limit");
    const chosen = chooseCaptions(info);
    if (!chosen) throw noCaptions();

    await ytDlp("--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", chosen.lang, "--sub-format", "json3",
      "--paths", dir, "--output", "%(id)s.%(ext)s");
    const lines = cleanLines(parseJson3(await readFile(join(dir, `${id}.${chosen.lang}.json3`), "utf8")));
    if (lines.length === 0) throw noCaptions();

    return {
      Video: {
        ID: id,
        Title: info.title ?? "",
        Channel: info.channel ?? "",
        DurationSeconds: Math.trunc(duration),
        Source: chosen.source,
      },
      Lines: lines,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function noCaptions(): KnownError {
  return new KnownError("no-captions", "video has no English or Hindi captions");
}

/**
 * Picks which captions to download: manual ones first, then YouTube's auto
 * captions in the language the lecture was spoken in.
 */
export function chooseCaptions(info: VideoInfo): { lang: string; source: string } | undefined {
  const manual = Object.keys(info.subtitles ?? {}).sort();
  for (const base of ["en", "hi"]) {
    const lang = manual.find((key) => key === base || key.startsWith(`${base}-`));
    if (lang) return { lang, source: "captions" };
  }

  // Auto captions list about 150 machine translations. "-orig" marks the spoken one.
  const candidates = ["hi-orig", "en-orig"];
  const language = info.language ?? "";
  const base = language.split("-")[0];
  if (base === "en" || base === "hi") candidates.push(language, base);
  const lang = candidates.find((key) => Object.hasOwn(info.automatic_captions ?? {}, key));
  return lang ? { lang, source: "auto-captions" } : undefined;
}

/**
 * Reads YouTube's json3 format. Each event with text becomes one line, kept
 * exactly as it came. cleanLines tidies them up.
 */
export function parseJson3(data: string): Line[] {
  let file: Record<string, unknown>;
  try {
    file = readObject(JSON.parse(data), "the file");
  } catch (error) {
    throw new Error(`read captions: ${messageOf(error)}`, { cause: error });
  }
  const lines = readList(file.events, "events", (item, at) => {
    const event = readObject(item, at);
    const texts = readList(event.segs, `${at}.segs`, (segment, where) => readText(readObject(segment, where).utf8, `${where}.utf8`));
    return { StartSeconds: Math.trunc(Number(event.tStartMs ?? 0) / 1000), Text: texts.join(""), empty: texts.length === 0 };
  });
  return lines.filter((line) => !line.empty).map(({ StartSeconds, Text }) => ({ StartSeconds, Text }));
}

// Runs yt-dlp and returns what it printed.
function runYtDlp(args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // Its JSON lists every format and translation, which can run to megabytes.
    const options = { signal, maxBuffer: 256 * 1024 * 1024, windowsHide: true };
    execFile("yt-dlp", ["--no-warnings", "--no-playlist", ...args], options, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      // Not error.message, which repeats the whole command.
      const reason = typeof error.code === "number" ? `exit status ${error.code}` : (error.code ?? error.name);
      reject(new Error(`yt-dlp: ${reason}: ${stderr.trim()}`, { cause: error }));
    });
  });
}
