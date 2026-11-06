import { Inject, Injectable } from "@nestjs/common";

import type { User } from "../auth/accounts.service.js";
import { DATABASE } from "../core/core.module.js";
import type { Database } from "../core/database.js";
import { dailyLimit, notesToday } from "../limits/limits.js";

/** The user as the website sees it. */
export interface UserView {
  user: { id: number; email: string; template: string; notes_today: number; daily_limit: number };
}

@Injectable()
export class UserViews {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async of({ id, email, template }: User): Promise<UserView> {
    return { user: { id, email, template, notes_today: await notesToday(this.db, id), daily_limit: dailyLimit } };
  }
}
