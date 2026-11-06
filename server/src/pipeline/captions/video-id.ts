import { KnownError } from "../../core/known-error.js";

/**
 * Pulls the video ID out of a link and rejects anything else. Only the ID
 * reaches yt-dlp, so a pasted link can't smuggle in anything extra.
 */
export function videoIdOf(link: string): string {
  const id = findId(link.trim());
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw new KnownError("bad-link", "not a YouTube video link");
  return id;
}

function findId(link: string): string {
  let url: URL;
  let path: string;
  try {
    url = new URL(link.includes("://") ? link : `https://${link}`);
    path = decodeURIComponent(url.pathname);
  } catch {
    return "";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";

  const parts = path.replace(/^\/+|\/+$/g, "").split("/");
  switch (url.hostname) {
    case "youtu.be":
      return parts[0];
    case "youtube.com":
    case "www.youtube.com":
    case "m.youtube.com":
      if (parts[0] === "watch") return url.searchParams.get("v") ?? "";
      if (parts.length === 2 && ["shorts", "live", "embed"].includes(parts[0])) return parts[1];
  }
  return "";
}
