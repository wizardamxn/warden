import { hasCode } from "../core/known-error.js";

/**
 * What a student reads when a step fails. Raw errors can hold Gemini's JSON, so
 * they stay in the logs.
 */
export function plainError(step: string, error: unknown): string {
  if (hasCode(error, "daily-quota")) return "We've used up today's AI limit. Please try again tomorrow.";
  if (hasCode(error, "busy")) return "The AI service is busy right now. Please try again in a few minutes.";
  if (hasCode(error, "checks")) return `We couldn't make this lecture's ${step}. Please try again.`;
  if (hasCode(error, "bad-link")) return "That isn't a YouTube video link.";
  if (hasCode(error, "too-long")) return "This video is over the 4 hour limit.";
  if (hasCode(error, "no-length")) return "This video has no fixed length. It may be a live stream.";
  if (hasCode(error, "no-captions")) return "This video has no English or Hindi captions.";
  if (step === "captions" || hasCode(error, "no-transcript")) return "We couldn't read this video from YouTube. Please try again.";
  return `Something went wrong making the ${step}. Please try again.`;
}
