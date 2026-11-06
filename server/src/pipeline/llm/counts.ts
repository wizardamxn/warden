/** How many of something to ask for: one for every so many seconds, within limits. */
export interface Scale {
  secondsPerItem: number;
  lowest: number;
  highest: number;
}

// Sections scale with the lecture's length. Asking in words for "more sections"
// gave 3 for 68 minutes, while a number in the prompt is followed.
export const sectionScale: Scale = { secondsPerItem: 7 * 60, lowest: 3, highest: 30 };
export const flashcardScale: Scale = { secondsPerItem: 6 * 60, lowest: 10, highest: 40 };
export const questionScale: Scale = { secondsPerItem: 12 * 60, lowest: 5, highest: 20 };

/** Scales a count with the lecture's length, within its limits. */
export function targetCount(durationSeconds: number, { secondsPerItem, lowest, highest }: Scale): number {
  return Math.min(Math.max(Math.floor((durationSeconds + secondsPerItem / 2) / secondsPerItem), lowest), highest);
}
