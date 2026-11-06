import { Controller, Get, UseGuards } from "@nestjs/common";

import type { User } from "../auth/accounts.service.js";
import { Library, type Card, type Lecture } from "../jobs/library.service.js";
import { SessionGuard, Student } from "./session.guard.js";

@Controller("v1")
@UseGuards(SessionGuard)
export class LibraryController {
  constructor(private readonly library: Library) {}

  @Get("library")
  async list(@Student() student: User): Promise<{ notes: Lecture[] }> {
    return { notes: await this.library.list(student.id) };
  }

  @Get("revise")
  async revise(@Student() student: User): Promise<{ cards: Card[] }> {
    return { cards: await this.library.revise(student.id) };
  }
}
