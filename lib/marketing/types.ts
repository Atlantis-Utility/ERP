import { unknownQuotes } from "./reviews";

/** Shared by the server and the page. Keys are Buffer's own service names. */
export type Platform = "linkedin" | "facebook" | "instagram" | "googlebusiness" | "tiktok" | "pinterest";

/**
 * Where each day's post goes. 0 is Sunday.
 *
 * Google, TikTok and Pinterest get fewer on purpose: the same graphic every
 * day reads as spam there, and none of them rewards daily business posts.
 */
export const PLATFORMS: { key: Platform; label: string; days: number[]; max: number }[] = [
  { key: "linkedin",       label: "LinkedIn",        days: [0, 1, 2, 3, 4, 5, 6], max: 3000 },
  { key: "facebook",       label: "Facebook",        days: [0, 1, 2, 3, 4, 5, 6], max: 5000 },
  { key: "instagram",      label: "Instagram",       days: [0, 1, 2, 3, 4, 5, 6], max: 2200 },
  { key: "googlebusiness", label: "Google Business", days: [1, 3, 5],             max: 1500 },
  { key: "tiktok",         label: "TikTok",          days: [2, 5],                max: 2200 },
  { key: "pinterest",      label: "Pinterest",       days: [1, 4],                max: 500 },
];

export const platformLabel = (key: string) => PLATFORMS.find((p) => p.key === key)?.label ?? key;

export function platformsFor(date: string): Platform[] {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return PLATFORMS.filter((p) => p.days.includes(day)).map((p) => p.key);
}

export type PostFormat = "image" | "carousel" | "video";

/** One carousel slide after the cover, or one video scene after the opening. */
export interface Slide {
  title: string;
  body: string;
  /** What the narrator says over it. Videos only. */
  say?: string;
}

/** Longest line for one scene. Six of these still fit in about a minute. */
export const MAX_SAY = 160;

/** Most slides after the first one. */
export const MAX_SLIDES: Record<PostFormat, number> = { image: 0, carousel: 6, video: 5 };

/**
 * What each day's post is made of. Carousels fall on Pinterest's days and
 * videos on TikTok's, so each network gets what it shows best.
 */
const FORMATS: PostFormat[] = ["image", "carousel", "video", "image", "carousel", "video", "image"];
export const formatFor = (date: string) => FORMATS[new Date(`${date}T12:00:00Z`).getUTCDay()];

/** What a network actually gets. Google takes one image and Pinterest one image or video. */
export function mediaFor(platform: Platform, format: PostFormat): "cover" | "images" | "document" | "video" {
  if (format === "image" || platform === "googlebusiness") return "cover";
  if (format === "video") return "video";
  if (platform === "pinterest") return "cover";
  // LinkedIn's swipeable post is a PDF. Loose images there become a grid.
  return platform === "linkedin" ? "document" : "images";
}

export type PostStatus = "draft" | "approved" | "sending" | "scheduled" | "attention" | "published" | "skipped";

export interface Delivery {
  platform: Platform;
  /** Buffer's id. Present means Buffer has it, so it must not be created again. */
  bufferId?: string;
  state: "scheduled" | "sent" | "error" | "unknown";
  error?: string;
  link?: string;
}

export interface MarketingPost {
  id: string;
  post_date: string;
  scheduled_at: string;
  theme: string;
  headline: string;
  subline: string;
  format: PostFormat;
  slides: Slide[];
  /** What the narrator says over a video's opening scene. */
  voiceover: string;
  link: string;
  angle: string;
  captions: Partial<Record<Platform, string>>;
  status: PostStatus;
  deliveries: Delivery[];
  approved_by: string | null;
  updated_at?: string;
}

export interface OutreachEmail {
  id: string;
  lead_id: string;
  company: string;
  email: string;
  step: number;
  subject: string;
  body: string;
  why: string;
  status: "draft" | "sent" | "replied" | "opted_out" | "discarded";
  sent_at: string | null;
}

export interface BufferChannel {
  id: string;
  name: string;
  service: Platform;
  organizationId: string;
  boardId?: string;
}

export interface Voice {
  id: string;
  name: string;
  about: string;
}

export interface MarketingReport {
  published: number;
  needAttention: number;
  leadsFound: number;
  emailsSent: number;
  replies: number;
  appointments: number;
}

/**
 * Things worth a second look before approving. A prompt is a request, not a
 * guarantee, and these are the claims that cost money when they are wrong.
 */
export function captionWarnings(text: string): string[] {
  const out: string[] = [];
  if (/\$\s?\d/.test(text)) out.push("mentions a price");
  if (/\d\s?(%|percent)/i.test(text)) out.push("quotes a percentage");
  if (/\b(guarantee[ds]?|never (goes|go) down|always (on|up)|cheapest|best in|#1|number one)\b/i.test(text)) {
    out.push("makes an absolute claim");
  }
  if (/\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/.test(text)) out.push("contains a phone number");
  if (unknownQuotes(text).length) out.push("has a quote that isn't one of your reviews");
  return out;
}
