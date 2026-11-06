import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { KnownError, messageOf } from "../core/known-error.js";
import { log, since, withLog } from "../core/log.js";
import type { Flashcard, Note, Question } from "../notes/note.js";
import { fetchTranscript } from "./captions/captions.js";
import type { Transcript } from "./captions/transcript.js";
import { videoIdOf } from "./captions/video-id.js";
import { FileStore } from "./file-store.js";
import { Usage, type Gemini } from "./llm/gemini.js";
import { makeFlashcards, makeNote, makeQuiz } from "./llm/study-material.js";
import type { Template } from "./llm/template.js";
import { stepsOf, type Step, type Store } from "./steps.js";

/** What the pipeline works with, besides the lecture. */
export interface Tools {
  gemini: Gemini;
  /** Path to a cookies.txt for yt-dlp, or empty. */
  cookiesFile: string;
}

/** The one-off run: it makes the note for one link, keeping each lecture's finished steps in workDir. */
export async function makeOneNote(tools: Tools, link: string, template: Template, workDir: string, signal: AbortSignal): Promise<Note> {
  const id = videoIdOf(link);
  const dir = join(workDir, id);
  await mkdir(dir, { recursive: true });
  return withLog({ video_id: id }, () => runPipeline(tools, link, template, new FileStore(dir), signal));
}

/**
 * Does every step that still needs doing. The three AI steps don't depend on
 * each other, so all of them run even if one fails. Without notes there's
 * nothing to show, so that's an error. A failed flashcards or quiz step comes
 * back in the note's failed_steps instead.
 */
export async function runPipeline({ gemini, cookiesFile }: Tools, link: string, template: Template, store: Store, signal: AbortSignal): Promise<Note> {
  const steps = stepsOf(template);

  const captions = await outcome(async () => {
    const transcript = await runStep(store, steps.captions, signal, () => fetchTranscript(link, cookiesFile, signal));
    if (transcript.Lines.length === 0) throw new Error("the saved transcript is empty");
    return transcript;
  });
  // The AI steps still start without a transcript, so each one records why it failed.
  const transcript = (): Transcript => {
    if (captions.ok) return captions.value;
    throw new KnownError("no-transcript", `no transcript: ${messageOf(captions.error)}`, { cause: captions.error });
  };

  const note = await outcome(() =>
    runStep(store, steps.notes, signal, async (usage) => makeNote(gemini, template, transcript(), usage, signal)));
  const cards = await outcome(() =>
    runStep(store, steps.flashcards, signal, async (usage) => makeFlashcards(gemini, template, transcript(), usage, signal)));
  const quiz = await outcome(() =>
    runStep(store, steps.quiz, signal, async (usage) => makeQuiz(gemini, template, transcript(), usage, signal)));
  if (!note.ok) throw note.error;

  const failed = [...(cards.ok ? [] : ["flashcards"]), ...(quiz.ok ? [] : ["quiz"])];
  return assemble(note.value, template.name, cards.ok ? cards.value : [], quiz.ok ? quiz.value : [], failed);
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

async function outcome<T>(work: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Puts the separately saved parts together as one note. The template comes from the job, never from the AI's answer. */
export function assemble(note: Note, template: string, flashcards: Flashcard[], quiz: Question[], failedSteps: string[]): Note {
  return { ...note, template, flashcards, quiz, failed_steps: failedSteps };
}

// Runs one step, unless the store has it saved or wasn't asked for it.
function runStep<T>(store: Store, step: Step<T>, signal: AbortSignal, generate: (usage: Usage) => Promise<T>): Promise<T> {
  return withLog({ step: step.name }, async () => {
    signal.throwIfAborted();
    const started = await store.start(step).catch((error: unknown) => {
      log.error("could not start the step", { reason: error });
      throw error;
    });
    if (!started.run) {
      log.debug("step not needed");
      return step.read(started.saved);
    }

    log.info("step started");
    const begun = performance.now();
    const usage = new Usage();
    const spent = () => ({
      duration: since(begun),
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cost_usd: usage.costUsd,
      cost_inr: usage.costRupees,
    });
    try {
      const result = await generate(usage);
      await store.done(step, result, usage);
      log.info("step finished", spent());
      return result;
    } catch (error) {
      if (signal.aborted) log.info("step stopped by shutdown", spent());
      else log.error("step failed", { ...spent(), reason: error });
      await store.fail(step, error, usage, signal.aborted).catch((failure: unknown) => {
        log.error("could not record the step's failure", { reason: failure });
      });
      throw error;
    }
  });
}
