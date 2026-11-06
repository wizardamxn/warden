import { Module, type DynamicModule } from "@nestjs/common";

import type { Database } from "./database.js";
import type { Settings } from "./settings.js";

export const SETTINGS = Symbol("settings");
export const DATABASE = Symbol("database");

/** Gives every other module the settings and the database. Whoever opened the database closes it. */
@Module({})
export class CoreModule {
  static with(settings: Settings, db: Database): DynamicModule {
    return {
      module: CoreModule,
      global: true,
      providers: [
        { provide: SETTINGS, useValue: settings },
        { provide: DATABASE, useValue: db },
      ],
      exports: [SETTINGS, DATABASE],
    };
  }
}
