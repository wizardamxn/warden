import { Module, type DynamicModule } from "@nestjs/common";

import { CoreModule } from "../core/core.module.js";
import type { Database } from "../core/database.js";
import type { Settings } from "../core/settings.js";
import { Gemini } from "../pipeline/llm/gemini.js";
import type { Tools } from "../pipeline/pipeline.js";
import { JobsModule } from "./jobs.module.js";
import { Runner, TOOLS } from "./runner.service.js";

/** Everything the worker program runs. */
@Module({})
export class WorkerModule {
  static with(settings: Settings, db: Database): DynamicModule {
    const tools: Tools = { gemini: new Gemini(settings.geminiKey), cookiesFile: settings.ytDlpCookies };
    return {
      module: WorkerModule,
      imports: [CoreModule.with(settings, db), JobsModule],
      providers: [Runner, { provide: TOOLS, useValue: tools }],
    };
  }
}
