import { KnownError, messageOf } from "../../core/known-error.js";
import { log } from "../../core/log.js";
import { firstChars } from "../../core/text.js";
import { modelTurn, userTurn, type Gemini, type Usage } from "./gemini.js";

/** One step's question for Gemini and how to check the answer. */
export interface Question<T> {
  /** For errors. */
  step: string;
  instructions: string;
  schema: string;
  prompt: string;
  /** Turns the parsed JSON into the answer, or throws if it's the wrong shape. */
  read: (value: unknown) => T;
  /** Lists what's wrong with the answer. It may fix small things in place. */
  check: (answer: T) => string[];
  /** A last chance, when the fix-up also fails its checks. True if it made the answer good enough. */
  rescue?: (answer: T) => boolean;
}

/**
 * Gets an answer and checks it. If the checks fail, Gemini gets the list of
 * problems and one chance to fix them, then the step stops.
 */
export async function ask<T>(gemini: Gemini, question: Question<T>, usage: Usage, signal: AbortSignal): Promise<T> {
  const contents = [userTurn(question.prompt)];
  let problems: string[] = [];
  for (const attempt of [1, 2]) {
    const text = await gemini.generate(question.instructions, contents, question.schema, usage, signal);

    let answer: T | undefined;
    try {
      answer = question.read(JSON.parse(text));
      problems = question.check(answer);
      if (problems.length === 0) return answer;
    } catch (error) {
      answer = undefined;
      problems = [`the answer is not valid JSON: ${messageOf(error)}`];
    }
    for (const problem of problems) log.warn("check failed", { attempt, problem: firstChars(problem, 300) });
    if (attempt === 2 && answer !== undefined && question.rescue?.(answer)) return answer;

    contents.push(
      modelTurn(text),
      userTurn(`Your answer has these problems. Send the whole answer again with them fixed:\n- ${problems.join("\n- ")}`),
    );
  }
  throw new KnownError("checks", `${question.step} failed the checks twice: ${problems.join("; ")}`);
}
