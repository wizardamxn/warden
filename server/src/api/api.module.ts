import { Module, type DynamicModule } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";

import { AuthModule } from "../auth/auth.module.js";
import { CoreModule } from "../core/core.module.js";
import type { Database } from "../core/database.js";
import { nestLog } from "../core/log.js";
import type { Settings } from "../core/settings.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { AuthController } from "./auth.controller.js";
import { ErrorFilter } from "./error.filter.js";
import { LibraryController } from "./library.controller.js";
import { MeController } from "./me.controller.js";
import { NotesController } from "./notes.controller.js";
import { OpenController } from "./open.controller.js";
import { allowOrigins, logRequests, readBody } from "./requests.js";
import { UserViews } from "./user-view.service.js";

@Module({})
export class ApiModule {
  static with(settings: Settings, db: Database): DynamicModule {
    return {
      module: ApiModule,
      imports: [CoreModule.with(settings, db), AuthModule, JobsModule],
      controllers: [AuthController, MeController, NotesController, LibraryController, OpenController],
      providers: [UserViews],
    };
  }
}

/**
 * Builds the HTTP API the website calls. It reads and writes the job list and the
 * accounts in Postgres. It never calls the AI and never talks to the worker. Only
 * settings.webOrigin may call it from a browser, plus localhost when it's the
 * local website.
 */
export async function createApi(settings: Settings, db: Database): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(ApiModule.with(settings, db), {
    logger: nestLog,
    abortOnError: false,
    // readBody does it, with our own limit and error sentences.
    bodyParser: false,
  });
  app.disable("x-powered-by");
  // The website polls for changes, so a "not modified" answer has no use.
  app.set("etag", false);
  app.use(logRequests, allowOrigins(settings.webOrigin), readBody);
  app.useGlobalFilters(new ErrorFilter());

  const server = app.getHttpServer();
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  server.keepAliveTimeout = 60_000;
  return app;
}
