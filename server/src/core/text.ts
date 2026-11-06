import { randomBytes } from "node:crypto";

// What Unicode counts as white space. JavaScript's own \s leaves out U+0085 and adds U+FEFF.
const spaces = /[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;

/** Splits text into words at any run of white space. */
export function words(text: string): string[] {
  return text.split(spaces).filter((word) => word !== "");
}

/** Cuts text to its first n characters, for logs and error messages. */
export function firstChars(text: string, n: number): string {
  const chars = [...text];
  return chars.length <= n ? text : chars.slice(0, n).join("") + "...";
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Random text nobody can guess. 26 characters hold 130 random bits. */
export function randomText(length = 26): string {
  return Array.from(randomBytes(length), (byte) => alphabet[byte % 32]).join("");
}
