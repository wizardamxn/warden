// Wrong passwords allowed in each window, by email and by IP address. An IP gets
// more, because a hostel or a phone network puts many students behind one.
export const throttleWindowMs = 15 * 60 * 1000;
export const triesPerEmail = 5;
export const triesPerIp = 20;
// Past this many entries, old ones are swept out.
export const throttleSweepAt = 10_000;

interface Window {
  start: number;
  failures: number;
}

/**
 * Counts wrong passwords, so guessing one is slow.
 * shortcut: counts live in this process's memory, so a restart forgets them and two API processes wouldn't share them. Move them to Postgres if the API ever runs as more than one process.
 */
export class Throttle {
  readonly tries = new Map<string, Window>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Says whether this email and IP may try a password now. */
  allowed(email: string, ip: string): boolean {
    return this.failures(`email:${email}`) < triesPerEmail && this.failures(`ip:${ip}`) < triesPerIp;
  }

  /** Counts one wrong password against both. */
  failed(email: string, ip: string): void {
    if (this.tries.size >= throttleSweepAt) {
      for (const [key, window] of this.tries) {
        if (this.now() - window.start >= throttleWindowMs) this.tries.delete(key);
      }
    }
    for (const key of [`email:${email}`, `ip:${ip}`]) {
      const failures = this.failures(key);
      const start = failures > 0 ? this.tries.get(key)!.start : this.now();
      this.tries.set(key, { start, failures: failures + 1 });
    }
  }

  // A key's wrong passwords in its current window.
  private failures(key: string): number {
    const window = this.tries.get(key);
    return window && this.now() - window.start < throttleWindowMs ? window.failures : 0;
  }
}
