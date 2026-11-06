import { Controller, Get, Inject, NotFoundException } from "@nestjs/common";

import { SETTINGS } from "../core/core.module.js";
import { hasCode } from "../core/known-error.js";
import type { Settings } from "../core/settings.js";
import { Queue } from "../jobs/queue.service.js";
import type { JobView } from "../jobs/view.js";

/** The routes anyone can call with no login. */
@Controller()
export class OpenController {
  constructor(
    private readonly queue: Queue,
    @Inject(SETTINGS) private readonly settings: Settings,
  ) {}

  @Get("healthz")
  health(): { ok: boolean } {
    return { ok: true };
  }

  /** The one note anyone can open. */
  @Get("v1/sample")
  async sample(): Promise<JobView> {
    const noSample = new NotFoundException("There's no sample lecture yet.");
    if (this.settings.sampleVideoId === "") throw noSample;
    try {
      return await this.queue.get(this.settings.sampleVideoId, "neet");
    } catch (error) {
      throw hasCode(error, "not-found") ? noSample : error;
    }
  }
}
