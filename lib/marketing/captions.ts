import type { Platform } from "./types";

const SITE = "atlantisutility.com";
/** How many hashtags each network rewards. The others get none. */
const TAGS: Partial<Record<Platform, number>> = { linkedin: 3, instagram: 5, tiktok: 4 };

/** The page a post points at, marked so the website's analytics can tell which network sent the visit. */
export const pageUrl = (path: string, platform: Platform) =>
  `https://${SITE}${path === "/" ? "" : path}?utm_source=${platform}&utm_medium=social`;

/** Links only work in captions on two networks. Google and Pinterest carry theirs as a button. */
function linkLine(path: string, platform: Platform): string {
  if (platform === "linkedin" || platform === "facebook") return pageUrl(path, platform);
  if (platform === "instagram" || platform === "tiktok") return `More at ${SITE}${path === "/" ? "" : path}`;
  return "";
}

/** The caption as it will be published: the words, then the link, then the hashtags. */
export function composeCaption(text: string, path: string, tags: string[], platform: Platform, max: number): string {
  const clean = [...new Set(tags.map((t) => t.replace(/[^\p{L}\p{N}_]/gu, "")).filter(Boolean))];
  const end = [linkLine(path, platform), clean.slice(0, TAGS[platform] ?? 0).map((t) => `#${t}`).join(" ")]
    .filter(Boolean).join("\n\n");
  const room = max - (end ? end.length + 2 : 0);
  return [text.trim().slice(0, room).trim(), end].filter(Boolean).join("\n\n");
}

/** Splits a finished caption back into its words and hashtags, so it can be reused elsewhere. */
export function takeApart(caption: string): { text: string; tags: string[] } {
  const paragraphs = caption.split(/\n{2,}/);
  const isTags = (p: string) => /^(#[\p{L}\p{N}_]+\s*)+$/u.test(p.trim());
  const isLink = (p: string) => /^(More at |https:\/\/)atlantisutility\.com\S*$/.test(p.trim());
  return {
    text: paragraphs.filter((p) => !isTags(p) && !isLink(p)).join("\n\n"),
    tags: paragraphs.filter(isTags).flatMap((p) => p.trim().split(/\s+/)),
  };
}
