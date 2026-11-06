import { Body, Controller, HttpCode, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";

import { Accounts } from "../auth/accounts.service.js";
import { JsonBody } from "./json-body.pipe.js";
import { clearSession, clientIp, sessionToken, setSession } from "./requests.js";
import { UserViews, type UserView } from "./user-view.service.js";

@Controller("v1/auth")
export class AuthController {
  constructor(
    private readonly accounts: Accounts,
    private readonly users: UserViews,
  ) {}

  @Post("signup")
  async signup(
    @Body(new JsonBody("Send an email, a password and a template.", "email", "password", "template"))
    body: Record<"email" | "password" | "template", string>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<UserView> {
    const { user, token } = await this.accounts.signup(body.email, body.password, body.template);
    setSession(request, response, token);
    return this.users.of(user);
  }

  @Post("login")
  @HttpCode(200)
  async login(
    @Body(new JsonBody("Send an email and a password.", "email", "password")) body: Record<"email" | "password", string>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<UserView> {
    const ip = clientIp(request.socket.remoteAddress ?? "", request.get("CF-Connecting-IP"));
    const { user, token } = await this.accounts.login(body.email, body.password, ip);
    setSession(request, response, token);
    return this.users.of(user);
  }

  @Post("logout")
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const token = sessionToken(request);
    if (token !== "") await this.accounts.logout(token);
    clearSession(request, response);
  }
}
