import { setTimeout as sleep } from "node:timers/promises";

import { Inject, Injectable } from "@nestjs/common";

import { log, since, withLog } from "../core/log.js";
import { templateFor } from "../pipeline/llm/template.js";
import { runPipeline, type Tools } from "../pipeline/pipeline.js";
import type { Job } from "./job.js";
import { Queue } from "./queue.service.js";

export const TOOLS = Symbol("tools");

// shortcut: polls every 2 seconds, use Postgres LISTEN/NOTIFY if the idle queries ever matter.
const pollEveryMs = 2000;

/** Runs the queue's jobs, one at a time. */
@Injectable()
export class Runner {
  constructor(
    private readonly queue: Queue,
    @Inject(TOOLS) private readonly tools: Tools,
  ) {}

  /** Runs jobs until the signal stops it. */
  async work(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const found = await this.runNext(signal).catch((error: unknown) => {
        log.error("could not run a job", { reason: error });
        return false;
      });
      if (!found) await sleep(pollEveryMs, undefined, { signal }).catch(() => {});
    }
  }

  /** Claims one job and runs its unfinished steps. False if nothing was waiting. */
  async runNext(signal: AbortSignal): Promise<boolean> {
    const claimed = await this.queue.claim();
    if (!claimed) return false;
    const { job, takenBack } = claimed;
    return withLog({ video_id: job.videoId, template: job.template, job_id: job.id }, async () => {
      log.info("job claimed");
      for (const step of takenBack) log.warn("took back a step from a stopped worker", { step });
      await this.run(job, signal);
      return true;
    });
  }

  private async run(job: Job, signal: AbortSignal): Promise<void> {
    const started = performance.now();
    const over = new AbortController();
    const lost = new AbortController();
    const holding = this.keepHold(job, over.signal, lost);
    try {
      const link = `https://www.youtube.com/watch?v=${job.videoId}`;
      const running = AbortSignal.any([signal, lost.signal]);
      // Every step records its own outcome, so the error here adds nothing.
      await runPipeline(this.tools, link, templateFor(job.template), job, running).catch(() => {});
    } finally {
      over.abort();
      await holding;
      await job.release().catch((error: unknown) => log.error("could not release the job", { reason: error }));
    }

    const duration = since(started);
    if (signal.aborted) {
      log.info("job stopped by shutdown, the next worker carries on", { duration });
      return;
    }
    const { status } = await this.queue.get(job.videoId, job.template);
    const logFinished = status === "partial" || status === "failed" ? log.warn : log.info;
    logFinished("job finished", { status, duration });
  }

  // Renews the hold while the job runs, so a slow job isn't mistaken for a stuck
  // one. It stops the job if another worker took it over.
  private async keepHold(job: Job, over: AbortSignal, lost: AbortController): Promise<void> {
    while (!over.aborted) {
      await sleep(this.queue.stuckAfterMs / 4, undefined, { signal: over }).catch(() => {});
      if (over.aborted) return;
      try {
        if (await job.renew()) continue;
        log.error("lost the job to another worker, stopping");
        lost.abort();
        return;
      } catch (error) {
        log.warn("could not renew the job's hold", { reason: error });
      }
    }
  }
}
