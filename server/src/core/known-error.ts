export type ErrorCode =
  // The link or the video.
  | "bad-link"
  | "too-long"
  | "no-length"
  | "no-captions"
  | "no-transcript"
  // Gemini.
  | "daily-quota"
  | "busy"
  | "checks"
  // Jobs and limits.
  | "not-found"
  | "lost-step"
  | "daily-limit"
  | "total-cap"
  // Accounts.
  | "bad-email"
  | "bad-password"
  | "bad-template"
  | "email-taken"
  | "wrong-login"
  | "too-many-tries"
  | "no-session";

/** An error the rest of the server can tell apart by its code. Its message is for the logs, never for students. */
export class KnownError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Says whether an error, or anything that caused it, has this code. */
export function hasCode(error: unknown, code: ErrorCode): boolean {
  for (let e = error; e instanceof Error; e = e.cause) {
    if (e instanceof KnownError && e.code === code) return true;
  }
  return false;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
