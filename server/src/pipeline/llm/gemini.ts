import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { setTimeout as sleep } from "node:timers/promises";

import { readList, readObject, readText } from "../../core/json.js";
import { KnownError, messageOf } from "../../core/known-error.js";
import { log } from "../../core/log.js";
import { firstChars } from "../../core/text.js";

const defaultBaseUrl = "https://generativelanguage.googleapis.com/v1beta";
export const model = "gemini-3.1-flash-lite";

// Paid prices per million tokens, from Google's pricing page on 2026-10-31.
const inputUsdPerMillion = 0.25;
const outputUsdPerMillion = 1.5;

// shortcut: fixed exchange rate for cost logs only, read a live rate if money ever depends on it.
const rupeesPerDollar = 85;

export const maxAttempts = 5;

// A long lecture's answer can take minutes.
const callTimeoutMs = 10 * 60 * 1000;

// A long hint from Google means a long outage, not a reason to sit idle.
const maxRetryWaitMs = 2 * 60 * 1000;

/**
 * Counts the tokens a step's calls used. It's passed in and added to, so the
 * count survives an error: a cut-off answer is still billed. outputTokens
 * includes thinking, which Google bills at the output price.
 */
export class Usage {
  inputTokens = 0;
  outputTokens = 0;

  /** What these tokens cost at paid prices. */
  get costUsd(): number {
    return (this.inputTokens * inputUsdPerMillion + this.outputTokens * outputUsdPerMillion) / 1_000_000;
  }

  /** costUsd in rupees, roughly. */
  get costRupees(): number {
    return this.costUsd * rupeesPerDollar;
  }
}

export interface Turn {
  role?: "user" | "model";
  parts: { text: string }[];
}

export const userTurn = (text: string): Turn => ({ role: "user", parts: [{ text }] });
export const modelTurn = (text: string): Turn => ({ role: "model", parts: [{ text }] });

/** Calls Gemini's HTTP API. */
export class Gemini {
  private readonly baseUrl: string;
  /** The first wait when Gemini is busy, longer each time. */
  private readonly retryWaitMs: number;

  constructor(
    private readonly key: string,
    options: { baseUrl?: string; retryWaitMs?: number } = {},
  ) {
    this.baseUrl = options.baseUrl ?? defaultBaseUrl;
    this.retryWaitMs = options.retryWaitMs ?? 15_000;
  }

  /** Makes one call and returns the JSON text Gemini wrote. */
  async generate(instructions: string, contents: Turn[], schema: string, usage: Usage, signal: AbortSignal): Promise<string> {
    if (this.key === "") throw new Error("GEMINI_API_KEY is not set, add it to server/.env");

    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: instructions }] },
      contents,
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: JSON.parse(schema) as unknown },
    });
    const data = await this.postWithRetries(body, signal);

    let answer: ReturnType<typeof readAnswer>;
    try {
      answer = readAnswer(JSON.parse(data));
    } catch (error) {
      throw new Error(`read gemini response: ${messageOf(error)}`, { cause: error });
    }
    usage.inputTokens += answer.inputTokens;
    usage.outputTokens += answer.outputTokens;
    if (answer.finishReason === undefined) throw new Error(`gemini gave no answer: ${firstChars(data, 500)}`);
    if (answer.finishReason !== "STOP") throw new Error(`gemini stopped early: ${answer.finishReason}`);
    return answer.text;
  }

  /**
   * Waits and tries again when Gemini is too busy or a per-minute limit is hit,
   * which pass on their own. A used-up daily quota won't pass, so it stops at
   * once. Failed calls aren't billed.
   */
  private async postWithRetries(body: string, signal: AbortSignal): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      log.debug("gemini call", { attempt });
      const { status, statusText, data } = await this.post(body, signal);
      if (status === 200) return data;
      // The body is kept, because it says which limit was hit.
      const problem = `gemini returned ${status} ${statusText}: ${firstChars(data, 500)}`;
      if (status !== 503 && status !== 429) throw new Error(problem);

      const reason = status === 429 ? "per-minute limit" : "busy";
      if (status === 429 && isDailyQuota(data)) {
        log.warn("gemini daily quota used up, not retrying", { status, reason: "daily quota" });
        throw new KnownError("daily-quota", `gemini's daily quota is used up: ${problem}`);
      }
      if (attempt === maxAttempts) {
        log.warn("gemini still refusing, giving up", { status, reason, attempt });
        throw new KnownError("busy", `gemini stayed busy: ${problem}`);
      }

      const wait = retryWait(data) ?? attempt * this.retryWaitMs;
      log.warn("gemini refused, retrying", { status, reason, attempt, wait: `${wait / 1000}s` });
      await sleep(wait, undefined, { signal });
    }
  }

  // node:http and not fetch, because fetch gives up on an answer that takes over 5 minutes to start.
  private post(body: string, signal: AbortSignal): Promise<{ status: number; statusText: string; data: string }> {
    const url = new URL(`${this.baseUrl}/models/${model}:generateContent`);
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const fail = (error: Error) => reject(new Error(`call gemini: ${error.message}`, { cause: error }));
      const request = send(
        url,
        {
          method: "POST",
          signal: AbortSignal.any([signal, AbortSignal.timeout(callTimeoutMs)]),
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
            // In a header, not the URL, so the key can't show up in error messages.
            "x-goog-api-key": this.key,
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("error", fail);
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              statusText: response.statusMessage ?? "",
              data: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      request.on("error", fail);
      request.end(body);
    });
  }
}

function readAnswer(value: unknown) {
  const response = readObject(value, "the response");
  const usage = readObject(response.usageMetadata, "usageMetadata");
  const count = (name: string) => Number(usage[name] ?? 0);
  const [candidate] = readList(response.candidates, "candidates", readObject);
  const content = readObject(candidate?.content, "content");
  const parts = readList(content.parts, "parts", readObject);
  return {
    inputTokens: count("promptTokenCount"),
    outputTokens: count("candidatesTokenCount") + count("thoughtsTokenCount"),
    /** Missing if Gemini gave no answer at all. */
    finishReason: candidate && readText(candidate.finishReason, "finishReason"),
    text: parts.filter((part) => part.thought !== true).map((part) => readText(part.text, "text")).join(""),
  };
}

// Reads a 429's body. Google names the limit in the violation's quotaId, such as
// GenerateRequestsPerDayPerProjectPerModel-FreeTier or
// GenerateRequestsPerMinutePerProjectPerModel-FreeTier.
function isDailyQuota(body: string): boolean {
  return /perday|per day/i.test(body);
}

/** The wait Google asks for in milliseconds, up to our limit, if the error body gives one. */
export function retryWait(body: string): number | undefined {
  try {
    const error = readObject(readObject(JSON.parse(body), "body").error, "error");
    for (const detail of readList(error.details, "details", readObject)) {
      // Google writes every duration in seconds, such as "40s" or "0.5s".
      const seconds = /^(\d+(?:\.\d+)?)s$/.exec(readText(detail.retryDelay, "retryDelay"))?.[1];
      if (seconds && Number(seconds) > 0) return Math.min(Number(seconds) * 1000, maxRetryWaitMs);
    }
  } catch {
    // Not the shape we know, so there's no hint in it.
  }
  return undefined;
}
