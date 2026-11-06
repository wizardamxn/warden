import { isIP } from "node:net";

import type { CookieOptions, NextFunction, Request, Response } from "express";

import { sessionSeconds, type User } from "../auth/accounts.service.js";
import { log, since, withLog } from "../core/log.js";
import { localWebOrigin } from "../core/settings.js";
import { randomText } from "../core/text.js";

// Plenty for one link or one login, too small to be worth abusing.
export const maxBodyBytes = 4 << 10;

const sessionCookie = "warden_session";

/** A request once the session guard has let it through. */
export interface StudentRequest extends Request {
  student?: User;
}

/**
 * Gives each request an ID, which also goes back to the caller, so a problem a
 * student reports can be found in the logs. Bodies, cookies and headers are never
 * logged: they hold passwords and session tokens.
 */
export function logRequests(request: Request, response: Response, next: NextFunction): void {
  const started = performance.now();
  const id = randomText(12);
  response.setHeader("X-Request-ID", id);
  response.on("close", () => {
    const status = response.statusCode;
    withLog({ request_id: id }, () => {
      const write = status >= 500 ? log.error : log.info;
      write("request", { method: request.method, path: request.path, status, duration: since(started) });
    });
  });
  withLog({ request_id: id }, next);
}

/**
 * Answers browsers. CORS alone only hides answers from other sites, so their
 * requests are refused too: any page open in the student's browser could
 * otherwise spend AI calls by posting to this address.
 */
export function allowOrigins(webOrigin: string) {
  const origins = webOrigin === localWebOrigin ? [webOrigin, "http://localhost:3000"] : [webOrigin];
  return (request: Request, response: Response, next: NextFunction): void => {
    response.vary("Origin");
    const origin = request.headers.origin;
    if (origin) {
      if (!origins.includes(origin)) {
        response.status(403).json({ error: "This site can't use the API." });
        return;
      }
      response.setHeader("Access-Control-Allow-Origin", origin);
      // The website sends the session cookie with every call.
      response.setHeader("Access-Control-Allow-Credentials", "true");
    }
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type");
      response.status(204).end();
      return;
    }
    next();
  };
}

/**
 * Reads a small body as it came. One that's too big or cut off is left out, and
 * the route answers 400 for it, after checking the login like for any other.
 */
export function readBody(request: Request, response: Response, next: NextFunction): void {
  if (request.method !== "POST" && request.method !== "PATCH") {
    next();
    return;
  }
  const body = new Promise<Buffer | undefined>((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= maxBodyBytes) {
        chunks.push(chunk);
      } else {
        // The rest is thrown away unread, and the connection with it.
        response.setHeader("Connection", "close");
        resolve(undefined);
      }
    });
    request.on("end", () => resolve(size <= maxBodyBytes ? Buffer.concat(chunks) : undefined));
    request.on("error", () => resolve(undefined));
  });
  // A promise, because it keeps the request's log fields and an event wouldn't.
  void body.then((data) => {
    request.body = data;
    next();
  });
}

/** The session token a request's cookie holds, or empty. */
export function sessionToken(request: Request): string {
  for (const pair of (request.headers.cookie ?? "").split(";")) {
    const equals = pair.indexOf("=");
    if (pair.slice(0, equals).trim() === sessionCookie) return pair.slice(equals + 1).trim();
  }
  return "";
}

export function setSession(request: Request, response: Response, token: string): void {
  response.cookie(sessionCookie, token, { ...cookieOptions(request.headers.host ?? ""), maxAge: sessionSeconds * 1000 });
}

export function clearSession(request: Request, response: Response): void {
  response.cookie(sessionCookie, "", { ...cookieOptions(request.headers.host ?? ""), maxAge: 0 });
}

/**
 * Keeps the session cookie out of reach of the page's scripts, not sent along by
 * other sites' forms, and HTTPS only except on this computer, where the API runs
 * on plain http.
 */
export function cookieOptions(host: string): CookieOptions {
  const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
  return { path: "/", httpOnly: true, sameSite: "lax", secure: !local };
}

/**
 * The address a request came from, for login throttling. Behind Cloudflare Tunnel
 * every request reaches us from this machine, and Cloudflare puts the real address
 * in CF-Connecting-IP.
 * shortcut: trusts CF-Connecting-IP on requests from this machine only, check this again if anything but the tunnel ever sits in front of the API.
 */
export function clientIp(remoteAddress: string, forwarded: string | undefined): string {
  // An IPv4 caller on a socket that also takes IPv6 shows up as ::ffff:1.2.3.4.
  const remote = remoteAddress.replace(/^::ffff:(?=\d+\.)/, "");
  const fromThisMachine = remote === "::1" || remote.startsWith("127.");
  return fromThisMachine && forwarded && isIP(forwarded) ? forwarded : remote;
}
