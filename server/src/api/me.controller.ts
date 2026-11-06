import { Body, Controller, Get, Patch, UseGuards } from "@nestjs/common";

import { Accounts, type User } from "../auth/accounts.service.js";
import { JsonBody } from "./json-body.pipe.js";
import { SessionGuard, Student } from "./session.guard.js";
import { UserViews, type UserView } from "./user-view.service.js";

@Controller("v1/me")
@UseGuards(SessionGuard)
export class MeController {
  constructor(
    private readonly accounts: Accounts,
    private readonly users: UserViews,
  ) {}

  @Get()
  me(@Student() student: User): Promise<UserView> {
    return this.users.of(student);
  }

  @Patch()
  async setTemplate(
    @Student() student: User,
    @Body(new JsonBody("Send a template.", "template")) body: Record<"template", string>,
  ): Promise<UserView> {
    return this.users.of(await this.accounts.setTemplate(student.id, body.template));
  }
}
