import { createParamDecorator, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";

import { Accounts, type User } from "../auth/accounts.service.js";
import { KnownError } from "../core/known-error.js";
import { addLogFields } from "../core/log.js";
import { sessionToken, type StudentRequest } from "./requests.js";

/** Lets a request through only with a live session, and remembers the student it belongs to. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly accounts: Accounts) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<StudentRequest>();
    request.student = await this.accounts.userFor(sessionToken(request));
    if (!request.student) throw new KnownError("no-session", "not logged in");
    addLogFields({ user_id: request.student.id });
    return true;
  }
}

/** The logged-in student, on a route behind SessionGuard. */
export const Student = createParamDecorator((_: unknown, context: ExecutionContext): User => {
  const { student } = context.switchToHttp().getRequest<StudentRequest>();
  if (!student) throw new Error("this route needs SessionGuard");
  return student;
});
