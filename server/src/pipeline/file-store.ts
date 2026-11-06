import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Started, Step, Store } from "./steps.js";

/**
 * Keeps a lecture's steps as files in one folder. A failed step leaves nothing
 * behind, so the next run tries it again.
 */
export class FileStore implements Store {
  constructor(private readonly dir: string) {}

  async start(step: Step): Promise<Started> {
    try {
      return { run: false, saved: JSON.parse(await readFile(join(this.dir, step.file), "utf8")) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { run: true };
      throw error;
    }
  }

  async done(step: Step, result: unknown): Promise<void> {
    await saveJson(join(this.dir, step.file), result);
  }

  async fail(): Promise<void> {}
}

/**
 * Writes to a temporary file first, so a crash can't leave a half-written file
 * that looks like a finished step.
 */
export async function saveJson(path: string, value: unknown): Promise<void> {
  const temp = `${path}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2));
  await rename(temp, path);
}
