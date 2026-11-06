import { Body, Controller, Get, HttpCode, Inject, Param, Post, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";

import type { User } from "../auth/accounts.service.js";
import { SETTINGS } from "../core/core.module.js";
import type { Settings } from "../core/settings.js";
import { Library } from "../jobs/library.service.js";
import { Queue } from "../jobs/queue.service.js";
import { isFinished, type JobView } from "../jobs/view.js";
import { videoIdOf } from "../pipeline/captions/video-id.js";
import { JsonBody } from "./json-body.pipe.js";
import { SessionGuard, Student } from "./session.guard.js";

/**
 * Reading and retrying only find lectures in the student's own library, under the
 * template they added it with.
 */
@Controller("v1/notes")
@UseGuards(SessionGuard)
export class NotesController {
  constructor(
    private readonly queue: Queue,
    private readonly library: Library,
    @Inject(SETTINGS) private readonly settings: Settings,
  ) {}

  @Post()
  async create(
    @Student() student: User,
    @Body(new JsonBody("Send a YouTube link.", "url")) body: Record<"url", string>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<JobView> {
    const view = await this.library.add(student.id, videoIdOf(body.url), student.template, this.settings.totalDailyCap);
    response.status(isFinished(view) ? 200 : 202);
    return view;
  }

  @Get(":video_id")
  async get(@Student() student: User, @Param("video_id") videoId: string): Promise<JobView> {
    return this.queue.get(videoId, await this.library.templateOf(student.id, videoId));
  }

  /** Never counts toward the daily limit: the lecture is already in the library. */
  @Post(":video_id/retry")
  @HttpCode(202)
  async retry(@Student() student: User, @Param("video_id") videoId: string): Promise<JobView> {
    return this.queue.retry(videoId, await this.library.templateOf(student.id, videoId));
  }
}
