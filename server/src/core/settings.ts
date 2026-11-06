import { readFileSync } from "node:fs";

import { isLogLevel, type LogLevel } from "./log.js";

/** Where the website runs on this machine. */
export const localWebOrigin = "http://127.0.0.1:3000";

/** The values the server needs to run. */
export interface Settings {
  geminiKey: string;
  databaseUrl: string;
  apiAddr: string;
  webOrigin: string;
  logLevel: LogLevel;
  /** How many new jobs all students together may start each day, India time. 0 means no cap. */
  totalDailyCap: number;
  /** The finished note anyone can open before signing up. */
  sampleVideoId: string;
  /** Path to a cookies.txt yt-dlp sends to YouTube. */
  ytDlpCookies: string;
}

/** Reads settings from the env file, if there is one. A real environment variable wins over the file. */
export function loadSettings(envFile: string): Settings {
  const file = readEnvFile(envFile);
  const value = (name: string, fallback: string) => process.env[name] || file.get(name) || fallback;

  const logLevel = value("LOG_LEVEL", "info").toLowerCase();
  if (!isLogLevel(logLevel)) throw new Error("LOG_LEVEL must be debug, info, warn or error");
  const totalCap = value("TOTAL_DAILY_CAP", "0");
  if (!/^\d+$/.test(totalCap)) throw new Error("TOTAL_DAILY_CAP must be a whole number, 0 for no cap");

  return {
    geminiKey: value("GEMINI_API_KEY", ""),
    databaseUrl: value("DATABASE_URL", ""),
    apiAddr: value("API_ADDR", "127.0.0.1:8080"),
    webOrigin: value("WEB_ORIGIN", localWebOrigin).replace(/\/+$/, ""),
    logLevel,
    totalDailyCap: Number(totalCap),
    sampleVideoId: value("SAMPLE_VIDEO_ID", ""),
    ytDlpCookies: value("YTDLP_COOKIES", ""),
  };
}

const required = { GEMINI_API_KEY: "geminiKey", DATABASE_URL: "databaseUrl" } as const;

/** Stops a program from starting without what it needs. It names the missing setting and never prints a value. */
export function requireSettings(settings: Settings, ...names: (keyof typeof required)[]): void {
  const missing = names.filter((name) => settings[required[name]] === "");
  if (missing.length > 0) throw new Error(`${missing.join(" and ")} not set, add to server/.env`);
}

// Understands KEY=value lines and # comments.
function readEnvFile(path: string): Map<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }

  const values = new Map<string, string>();
  // Windows Notepad can start a file with an invisible byte-order mark.
  text.replace(/^\uFEFF/, "").split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const equals = line.indexOf("=");
    // Only the line number: the line itself could hold a secret.
    if (equals < 0) throw new Error(`${path} line ${i + 1}: expected KEY=value`);
    values.set(line.slice(0, equals).trim(), line.slice(equals + 1).trim().replace(/^["']+|["']+$/g, ""));
  });
  return values;
}
