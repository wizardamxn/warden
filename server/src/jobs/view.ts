import { readFlashcards, readNote, readQuiz, type Note } from "../notes/note.js";
import { assemble } from "../pipeline/pipeline.js";
import { stepNames, type StepName } from "../pipeline/steps.js";

export type JobStatus = "queued" | "running" | "done" | "partial" | "failed";

/** One step as the website sees it. */
export interface StepView {
  name: StepName;
  status: string;
  error: string;
}

/** A job as the website sees it. */
export interface JobView {
  video_id: string;
  status: JobStatus;
  steps: StepView[];
  note: Note | null;
  error: string;
}

/**
 * One step as stored. result is null for captions: the transcript is big, and the
 * website doesn't need it.
 */
export interface StepRow {
  name: string;
  status: string;
  error: string;
  result: unknown;
}

/** Says no more work is coming unless someone retries. */
export function isFinished(view: JobView): boolean {
  return view.status === "done" || view.status === "partial" || view.status === "failed";
}

/** Works out the view from the steps, so there's only one place that says how a job is doing. */
export function buildView(videoId: string, template: string, held: boolean, stored: StepRow[]): JobView {
  const row = (name: StepName) => stored.find((step) => step.name === name);
  const steps = stepNames.map((name) => ({ name, status: row(name)?.status ?? "", error: row(name)?.error ?? "" }));
  const status = overallStatus(steps, held);
  const error = status === "failed" ? (steps.find((step) => step.error !== "")?.error ?? "") : "";
  const view: JobView = { video_id: videoId, status, steps, note: null, error };

  if (row("notes")?.status !== "done") return view;
  const resultOf = (name: StepName) => (row(name)?.status === "done" ? row(name)?.result : undefined);
  const failed = (["flashcards", "quiz"] as const).filter((name) => row(name)?.status === "failed");
  view.note = assemble(readNote(resultOf("notes")), template, readFlashcards(resultOf("flashcards")), readQuiz(resultOf("quiz")), failed);
  return view;
}

export function overallStatus(steps: Pick<StepView, "name" | "status">[], held: boolean): JobStatus {
  const any = (status: string) => steps.some((step) => step.status === status);
  if (any("running") || (any("pending") && held)) return "running";
  if (any("pending")) return "queued";
  if (!steps.some((step) => step.name === "notes" && step.status === "done")) return "failed";
  return any("failed") ? "partial" : "done";
}
