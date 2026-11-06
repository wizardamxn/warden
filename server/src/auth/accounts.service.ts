import { createHash } from "node:crypto";

import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";

import { DATABASE } from "../core/core.module.js";
import { inTransaction, type Database } from "../core/database.js";
import { KnownError } from "../core/known-error.js";
import { randomText } from "../core/text.js";
import { isTemplateName, type TemplateName } from "../notes/note.js";
import { checkPassword, hashPassword } from "./password.js";
import { Throttle } from "./throttle.js";

/** How long a login lasts. */
export const sessionSeconds = 30 * 24 * 60 * 60;

const minPassword = 8;
const maxPassword = 128;
const maxEmailBytes = 254;
// Our tokens are 26 characters. Anything much longer isn't ours.
const maxToken = 64;

/** A student's account. */
export interface User {
  id: number;
  email: string;
  template: TemplateName;
}

/** What a signup or login gives back: who it is, and the token for their cookie. */
export interface Session {
  user: User;
  token: string;
}

/**
 * Our own login: accounts, passwords and sessions. Supabase is only the database.
 * There is no email service yet, so there's no email check and no password reset.
 */
@Injectable()
export class Accounts implements OnModuleInit {
  private readonly tries = new Throttle();
  private noAccountHash = "";

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // Checked when an email has no account, so a login takes the same time either
  // way and doesn't reveal which emails have accounts.
  async onModuleInit(): Promise<void> {
    this.noAccountHash = await hashPassword("no account has this password");
  }

  /** Makes an account and logs it in. */
  async signup(rawEmail: string, password: string, template: string): Promise<Session> {
    const email = cleanEmail(rawEmail);
    const length = [...password].length;
    if (length < minPassword || length > maxPassword) throw new KnownError("bad-password", "password must be 8 to 128 characters");
    checkTemplate(template);

    const { rows } = await this.db.query<User>(
      `INSERT INTO users (email, password_hash, template) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING RETURNING id, email, template`,
      [email, await hashPassword(password), template],
    );
    if (rows.length === 0) throw new KnownError("email-taken", "this email already has an account");
    return { user: rows[0], token: await this.newSession(rows[0].id) };
  }

  /**
   * Checks a password and starts a session. A wrong email and a wrong password
   * give the same error. Too many wrong passwords for this email or this IP
   * address stop it before the password is even checked.
   */
  async login(rawEmail: string, password: string, ip: string): Promise<Session> {
    const email = rawEmail.trim().toLowerCase();
    const wrongLogin = new KnownError("wrong-login", "wrong email or password");
    if (Buffer.byteLength(email) > maxEmailBytes || [...password].length > maxPassword) throw wrongLogin;
    if (!this.tries.allowed(email, ip)) throw new KnownError("too-many-tries", "too many wrong passwords");

    const { rows } = await this.db.query<User & { password_hash: string }>(
      "SELECT id, email, template, password_hash FROM users WHERE email = $1",
      [email],
    );
    const found = rows.at(0);
    const matches = await checkPassword(found?.password_hash ?? this.noAccountHash, password);
    if (!found || !matches) {
      this.tries.failed(email, ip);
      throw wrongLogin;
    }
    const { id, template } = found;
    return { user: { id, email: found.email, template }, token: await this.newSession(id) };
  }

  /** Ends the session with this token, if there is one. */
  async logout(token: string): Promise<void> {
    await this.db.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
  }

  /**
   * Finds whose session a token is, if it's a live one. It looks the token up by
   * its SHA-256, so how long the lookup takes says nothing useful about the token:
   * nobody can choose what its hash starts with.
   */
  async userFor(token: string): Promise<User | undefined> {
    if (token === "" || token.length > maxToken) return undefined;
    const { rows } = await this.db.query<User>(
      `SELECT u.id, u.email, u.template FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hashToken(token)],
    );
    return rows.at(0);
  }

  /** Changes the template a student's next notes are made with. */
  async setTemplate(userId: number, template: string): Promise<User> {
    checkTemplate(template);
    const { rows } = await this.db.query<User>("UPDATE users SET template = $2 WHERE id = $1 RETURNING id, email, template", [userId, template]);
    if (rows.length === 0) throw new Error("the student's account is gone");
    return rows[0];
  }

  // Starts a session and returns its token. Only the token's hash is stored. The
  // user's expired sessions are cleared out on the way.
  private async newSession(userId: number): Promise<string> {
    const token = randomText();
    await inTransaction(this.db, async (tx) => {
      await tx.query("DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()", [userId]);
      await tx.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))", [
        hashToken(token),
        userId,
        sessionSeconds,
      ]);
    });
    return token;
  }
}

function checkTemplate(template: string): void {
  if (!isTemplateName(template)) throw new KnownError("bad-template", "unknown template");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Words joined by single dots, in the characters an address may use unquoted.
const atom = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~\\u0080-\\u{10ffff}-]+";
const emailPattern = new RegExp(`^${atom}(\\.${atom})*@${atom}(\\.${atom})+$`, "u");

/**
 * Trims an email and lower-cases it, the form it's stored and compared in, and
 * refuses anything that isn't a plain address.
 */
export function cleanEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (Buffer.byteLength(email) > maxEmailBytes || !emailPattern.test(email)) throw new KnownError("bad-email", "not an email address");
  return email;
}
