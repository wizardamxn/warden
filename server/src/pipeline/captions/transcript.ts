import { readList, readObject, readText, readWhole } from "../../core/json.js";
import { words } from "../../core/text.js";

// The capital keys are how transcripts have been saved since the first
// lecture, in Postgres and in .work/. Changing them would lose every saved one.

/** What we know about a lecture before making its note. */
export interface Video {
  ID: string;
  Title: string;
  Channel: string;
  DurationSeconds: number;
  /** "captions" or "auto-captions" */
  Source: string;
}

/** One caption line and the second of the video it starts at. */
export interface Line {
  StartSeconds: number;
  Text: string;
}

/** The saved result of the captions step. */
export interface Transcript {
  Video: Video;
  Lines: Line[];
}

export function readTranscript(value: unknown): Transcript {
  const saved = readObject(value, "the transcript");
  const video = readObject(saved.Video, "Video");
  return {
    Video: {
      ID: readText(video.ID, "Video.ID"),
      Title: readText(video.Title, "Video.Title"),
      Channel: readText(video.Channel, "Video.Channel"),
      DurationSeconds: readWhole(video.DurationSeconds, "Video.DurationSeconds"),
      Source: readText(video.Source, "Video.Source"),
    },
    Lines: readList(saved.Lines, "Lines", (item, at) => {
      const line = readObject(item, at);
      return { StartSeconds: readWhole(line.StartSeconds, `${at}.StartSeconds`), Text: readText(line.Text, `${at}.Text`) };
    }),
  };
}

/**
 * Tidies each line's spacing, then drops empty lines and any line that repeats
 * the one before it. Half of YouTube's raw lines are only a newline.
 */
export function cleanLines(lines: Line[]): Line[] {
  const cleaned: Line[] = [];
  for (const line of lines) {
    const text = words(line.Text).join(" ");
    if (text === "" || cleaned.at(-1)?.Text === text) continue;
    cleaned.push({ StartSeconds: line.StartSeconds, Text: text });
  }
  return cleaned;
}

/**
 * Writes lines as a transcript for the AI, one "[655] text" line each.
 * Plain seconds on purpose: given "[10:55]", Gemini wrote 1055 instead of 655.
 */
export function formatLines(lines: Line[]): string {
  return lines.map((line) => `[${line.StartSeconds}] ${line.Text}\n`).join("");
}
