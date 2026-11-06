import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import type { Response } from "express";

import { KnownError, type ErrorCode } from "../core/known-error.js";
import { log } from "../core/log.js";
import { dailyLimit } from "../limits/limits.js";

// What students read for each error a route can end with.
const answers: Partial<Record<ErrorCode, [status: number, sentence: string]>> = {
  "bad-link": [400, "That isn't a YouTube video link."],
  "bad-email": [400, "Enter a real email address."],
  "bad-password": [400, "Use a password of 8 to 128 characters."],
  "bad-template": [400, "Pick NEET or General."],
  "no-session": [401, "Log in to continue."],
  "wrong-login": [401, "Wrong email or password."],
  "not-found": [404, "We don't have a note for this video."],
  "email-taken": [409, "This email already has an account. Log in instead."],
  "too-many-tries": [429, "Too many wrong passwords. Please wait 15 minutes and try again."],
  "daily-limit": [429, `You've made ${dailyLimit} notes today. More tomorrow.`],
  "total-cap": [503, "Warden is at its limit for today. Try again tomorrow."],
};

/** Turns every error into {"error": "<a plain sentence for students>"}. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const [status, sentence] = this.answer(error);
    const response = host.switchToHttp().getResponse<Response>();
    if (!response.headersSent) response.status(status).json({ error: sentence });
  }

  private answer(error: unknown): [number, string] {
    const known = error instanceof KnownError ? answers[error.code] : undefined;
    if (known) return known;
    if (error instanceof HttpException && error.getStatus() < 500) {
      // An address with no route, or with a broken % in it, has a message from Nest or Express, which isn't for students.
      const badAddress = /^(Cannot|Failed to decode) /.test(error.message);
      return [error.getStatus(), badAddress ? "There's nothing here." : error.message];
    }
    log.error("request failed", { reason: error });
    return [500, "Something went wrong on our side. Please try again."];
  }
}
