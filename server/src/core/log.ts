import { AsyncLocalStorage } from "node:async_hooks";

import type { LoggerService } from "@nestjs/common";

const levels = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof levels)[number];
type Fields = Record<string, unknown>;

export function isLogLevel(value: string): value is LogLevel {
  return (levels as readonly string[]).includes(value);
}

const context = new AsyncLocalStorage<Fields>();
let lowest: LogLevel = "info";
let write = (line: string): void => void process.stderr.write(line);

/** Sets the lowest level that's logged. */
export function setupLog(level: LogLevel): void {
  lowest = level;
}

/** Sends log lines somewhere else, for tests. Returns a function that puts them back. */
export function captureLog(into: (line: string) => void): () => void {
  const before = write;
  write = into;
  return () => {
    write = before;
  };
}

/**
 * Adds fields to every line logged while fn runs, such as video_id, job_id, step or
 * request_id, so the pipeline never has to pass them along by hand.
 */
export function withLog<T>(fields: Fields, fn: () => T): T {
  return context.run({ ...context.getStore(), ...fields }, fn);
}

/** Adds fields to the rest of the work withLog is running, such as who a request is from. */
export function addLogFields(fields: Fields): void {
  Object.assign(context.getStore() ?? {}, fields);
}

// Readable key=value text on stderr. Stderr keeps stdout free for what a one-off run prints.
function line(level: LogLevel, message: string, fields: Fields = {}): void {
  if (levels.indexOf(level) < levels.indexOf(lowest)) return;
  const now = new Date();
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
  const all = {
    time: `${time}.${String(now.getMilliseconds()).padStart(3, "0")}`,
    level: level.toUpperCase(),
    msg: message,
    ...context.getStore(),
    ...fields,
  };
  write(Object.entries(all).map(([key, value]) => `${key}=${shown(value)}`).join(" ") + "\n");
}

function shown(value: unknown): string {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  // Quoted when it could be mistaken for more fields or more lines.
  return text === "" || /[\s"=\p{Cc}]/u.test(text) ? JSON.stringify(text) : text;
}

export const log = {
  debug: (message: string, fields?: Fields) => line("debug", message, fields),
  info: (message: string, fields?: Fields) => line("info", message, fields),
  warn: (message: string, fields?: Fields) => line("warn", message, fields),
  error: (message: string, fields?: Fields) => line("error", message, fields),
};

/** Puts Nest's own messages in the same log. Its start-up chatter only shows at debug. */
export const nestLog: LoggerService = {
  log: (message: unknown) => log.debug(String(message)),
  debug: (message: unknown) => log.debug(String(message)),
  verbose: (message: unknown) => log.debug(String(message)),
  warn: (message: unknown) => log.warn(String(message)),
  error: (message: unknown) => log.error(String(message)),
  fatal: (message: unknown) => log.error(String(message)),
};

/** How long ago started was, for logs. started comes from performance.now(). */
export function since(started: number): string {
  const ms = Math.round(performance.now() - started);
  return ms < 1000 ? `${ms}ms` : `${ms / 1000}s`;
}
