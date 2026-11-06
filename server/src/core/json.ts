// Readers for JSON we didn't just write ourselves: the AI's answers, saved
// results and files. A missing or null value becomes an empty one, and a value of
// the wrong type is an error that says where it is.

export function readObject(value: unknown, at: string): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${at} must be an object`);
  return value as Record<string, unknown>;
}

export function readList<T>(value: unknown, at: string, read: (item: unknown, at: string) => T): T[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError(`${at} must be a list`);
  return value.map((item, i) => read(item, `${at}[${i}]`));
}

export function readText(value: unknown, at: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") throw new TypeError(`${at} must be text`);
  return value;
}

export function readWhole(value: unknown, at: string): number {
  if (value === null || value === undefined) return 0;
  if (typeof value !== "number" || !Number.isInteger(value)) throw new TypeError(`${at} must be a whole number`);
  return value;
}
