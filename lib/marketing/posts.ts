import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { client, isAnalysisConfigured, record } from "@/lib/email-intel/analyze";
import { BufferRefused, createPost, deletePost, isBufferConfigured, listChannels, readPost, uploadAsset, type BufferAsset } from "./buffer";
import { composeCaption, takeApart } from "./captions";
import { renderSlide } from "./card";
import { MarketingError } from "./errors";
import { COMPANY_FACTS, PAGES, PAIN_POINTS } from "./facts";
import { renderSlides, renderVideo, slidesToPdf } from "./media";
import { briefForPrompt, isStale, readBrief, refreshBrief } from "./research";
import { REVIEWS } from "./reviews";
import { readSettings, saveSettings } from "./settings";
import { STARTER_WEEK, starterCaptions } from "./starter";
import { addDays, officeDate, postTime } from "./time";
import { isVoiceConfigured, narrate } from "./voice";
import {
  formatFor, MAX_SAY, MAX_SLIDES, mediaFor, PLATFORMS, platformLabel, platformsFor,
  type BufferChannel, type Delivery, type MarketingPost, type Platform, type PostFormat, type PostStatus, type Slide,
} from "./types";

/**
 * Social posts: drafted a week ahead, approved by a person, published by
 * Buffer. Nothing in this file publishes a post nobody approved.
 */
const MODEL = "claude-sonnet-5-5";
const DAYS_AHEAD = 7;

const db = () => createServiceRoleClient();
const now = () => new Date().toISOString();

export async function getPost(id: string): Promise<MarketingPost> {
  const { data, error } = await db().from("marketing_posts").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new MarketingError("That post no longer exists");
  return data as MarketingPost;
}

async function patch(id: string, values: Partial<MarketingPost> & { approved_at?: string | null }) {
  const { error } = await db().from("marketing_posts").update({ ...values, updated_at: now() }).eq("id", id);
  if (error) throw error;
}

/** Moves a post on only if it is still where we think it is, so two clicks can't both act. */
async function claim(id: string, from: PostStatus[], to: PostStatus): Promise<boolean> {
  const { data, error } = await db()
    .from("marketing_posts").update({ status: to, updated_at: now() }).eq("id", id).in("status", from).select("id");
  if (error) throw error;
  return (data ?? []).length === 1;
}

/** Dates from tomorrow that have no post yet. */
async function openDates(count: number): Promise<string[]> {
  const start = addDays(officeDate(), 1);
  const { data, error } = await db().from("marketing_posts").select("post_date").gte("post_date", start);
  if (error) throw error;
  const taken = new Set((data ?? []).map((r) => r.post_date as string));
  const out: string[] = [];
  for (let i = 0; out.length < count; i++) {
    const date = addDays(start, i);
    if (!taken.has(date)) out.push(date);
  }
  return out;
}

// ── Accounts ─────────────────────────────────────────────────────────────

export async function chooseChannel(service: Platform, id: string): Promise<void> {
  await saveSettings({ channels: { ...(await readSettings()).channels, [service]: id } });
}

/** With two accounts on one network it never guesses: the wrong one could be somebody's personal profile. */
export function pickChannel(
  service: Platform, channels: BufferChannel[], chosen: Partial<Record<Platform, string>>,
): BufferChannel | "choose" | null {
  const mine = channels.filter((c) => c.service === service);
  return mine.find((c) => c.id === chosen[service]) ?? (mine.length > 1 ? "choose" : mine[0] ?? null);
}

// ── Writing ──────────────────────────────────────────────────────────────

/** Puts the first week on the calendar, for approval. Only ever once. */
export async function loadStarterWeek(): Promise<number> {
  const { count, error: countErr } = await db().from("marketing_posts").select("id", { count: "exact", head: true });
  if (countErr) throw countErr;
  if (count) throw new MarketingError("The calendar already has posts in it");
  const dates = await openDates(STARTER_WEEK.length);
  const { error } = await db().from("marketing_posts").insert(
    dates.map((date) => {
      const p = STARTER_WEEK[new Date(`${date}T12:00:00Z`).getUTCDay()];
      return {
        post_date: date, scheduled_at: postTime(date), format: formatFor(date),
        theme: p.theme, angle: p.angle, headline: p.headline, subline: p.subline, slides: p.slides, voiceover: p.voiceover ?? "", link: p.link,
        captions: starterCaptions(p, platformsFor(date)), status: "draft",
      };
    }),
  );
  if (error) throw error;
  return dates.length;
}

const captionShape = z.object({
  linkedin: z.string(), facebook: z.string(), instagram: z.string(),
  googlebusiness: z.string(), tiktok: z.string(), pinterest: z.string(),
});
const PostSchema = z.object({
  audience: z.string().describe("Who this is for, in a few words"),
  pain: z.string().describe("The one problem it opens with, in a short sentence"),
  outcome: z.string().describe("What gets better for them, in a short sentence"),
  theme: z.string().describe("Two or three words, shown small above the headline"),
  headline: z.string().describe("The hook. On the graphic, the carousel cover or the video's first frame. At most 60 characters"),
  subline: z.string().describe("One line that makes them need the next one. At most 70 characters"),
  slides: z.array(z.object({
    title: z.string().describe("At most 50 characters"),
    body: z.string().describe("One sentence. At most 110 characters, or 75 for a video"),
    say: z.string().describe(`Video only: what the narrator says over this scene. At most ${MAX_SAY} characters. Empty for a carousel`),
  })).describe("What follows the headline. Empty for an image post"),
  voiceover: z.string().describe(`Video only: what the narrator says over the opening. At most ${MAX_SAY} characters. Empty otherwise`),
  page: z.enum(Object.keys(PAGES) as [string, ...string[]]).describe("The page that best continues this post"),
  captions: captionShape.describe("One caption per platform, with no links and no hashtags. Empty string for a platform not asked for"),
  hashtags: z.array(z.string()).describe("Five, most relevant first: what the audience follows, the topic, and one local"),
});

const example = (day: number) => {
  const { angle, theme, headline, subline, slides, voiceover, text } = STARTER_WEEK[day];
  return JSON.stringify({ angle, theme, headline, subline, voiceover, slides, linkedin: text });
};

const SYSTEM = `You are the social media writer for Atlantis Utility, a business phone and IT company in Ventura, California. Readers own or run small local businesses: trades, clinics, restaurants, shops, property managers, offices. They are busy, they don't care about phone systems, and they are scrolling. They do care about lost customers, wasted evenings and looking unprofessional.

What Atlantis does. These are the only facts you may use about it:
- ${COMPANY_FACTS}

Problems our readers have:
- ${PAIN_POINTS}

Real customer reviews, word for word:
- ${REVIEWS.join("\n- ")}

How a post works:
1. Hook. Put the reader inside a moment they recognise, with a time, a place or an object: the truck, the front desk at noon, the unlabeled closet. Never open with the company, the product, "Did you know" or "In today's world".
2. Pain. Say what it costs them in their own terms: the customer who didn't call back, the interrupted dinner.
3. Turn. One plain idea that changes it. Explain how it works in a sentence.
4. Outcome. The same moment again, going well.
5. One next step: a question, a thing to try today, or a free consultation.
Give away something useful even to a reader who never calls us. One idea per post.

Honesty, which matters more than any of the above:
- Claim nothing about Atlantis that isn't in the facts. If a post needs a fact you don't have, write a different post.
- A story about a customer may only come from the reviews, quoted exactly, adding no detail. Every other story is an everyday scene, told as "picture this" or in the second person, and never as something that happened to a customer of ours.
- No prices, discounts, percentages, statistics, deadlines, guarantees or phone numbers. Don't name competitors.
- Alarm, elevator and emergency lines are safety equipment. Be practical about them, don't frighten people, and never suggest changing one without planning.

Style: short sentences, plain words, a little dry humour. No emoji, no hype, no exclamation marks, no jargon without explaining it. Say "AI receptionist" rather than talking about AI in general.

Formats:
- image: a headline and subline that work with no caption. No slides.
- carousel: a cover, then 4 to 6 slides. Each slide is one step or example and makes them want the next. The last slide is the next step.
- video: a vertical video of about 25 seconds, with words on screen and a person reading a voice-over. The headline opens it, then 4 or 5 scenes tell a small story: the moment, the cost, the turn, the outcome, the next step.
  On screen: short lines that tell the whole story to somebody watching with the sound off.
  Voice-over: the same story as one person telling a friend, not the screen read out. One line per scene, two short sentences at most, 65 to 85 words over the whole video. Each line is recorded on its own, so make it whole sentences that sound finished, while still leading into the next. Use contractions, uneven sentence lengths and ordinary connecting words. Write times and numbers the way people say them ("quarter past twelve"). No stage directions, brackets, web addresses or symbols. The narrator is a storyteller, not a customer and not an employee: never "I had this customer".

Captions add to the graphic, they don't repeat it:
- LinkedIn: 60 to 120 words in short paragraphs. The first line must earn the "see more" click. End with a real question.
- Facebook: 40 to 90 words, like a neighbour who knows phones.
- Instagram: 40 to 80 words. The first line is a hook of its own.
- Google Business: two or three sentences for somebody searching nearby. Use the page's search phrase naturally and mention Ventura.
- TikTok: one line under 100 characters that makes them watch to the end.
- Pinterest: one or two sentences built around the page's search phrase, under 400 characters.
Use the search phrase once in LinkedIn and Facebook where it reads naturally. The link and the hashtags are added for you, so never write either, and never say "link in bio".

Pages, with what people search for to find them:
${Object.entries(PAGES).map(([path, words]) => `- ${path}: ${words.join(", ")}`).join("\n")}

Two posts we were happy with, a carousel and a video. Match the standard, not the wording:
${example(1)}
${example(2)}`;

const cut = (s: string, max: number) => s.trim().slice(0, max);
const tidySlides = (slides: Slide[], format: PostFormat): Slide[] =>
  slides.filter((s) => s.title.trim()).slice(0, MAX_SLIDES[format]).map((s) => ({
    title: cut(s.title, 80), body: cut(s.body, 180),
    ...(format === "video" ? { say: cut(s.say ?? "", MAX_SAY) } : {}),
  }));

function tidy(p: z.infer<typeof PostSchema>, wanted: Platform[], planned: PostFormat) {
  const captions: Partial<Record<Platform, string>> = {};
  for (const { key, max } of PLATFORMS) {
    if (wanted.includes(key) && p.captions[key].trim()) captions[key] = composeCaption(p.captions[key], p.page, p.hashtags, key, max);
  }
  const slides = tidySlides(p.slides, planned);
  return {
    // A story with nothing after the hook is just a graphic.
    format: slides.length < 2 ? "image" as const : planned, slides: slides.length < 2 ? [] : slides,
    angle: `For ${cut(p.audience, 80)}. Pain: ${cut(p.pain, 160)} Outcome: ${cut(p.outcome, 160)}`,
    theme: cut(p.theme, 40), headline: cut(p.headline, 110), subline: cut(p.subline, 110), link: p.page,
    voiceover: planned === "video" ? cut(p.voiceover, MAX_SAY) : "", captions,
  };
}

/** Drafts a post for each open day in the week ahead. Returns how many. */
export async function draftAhead(): Promise<number> {
  if (!isAnalysisConfigured()) throw new MarketingError("ANTHROPIC_API_KEY isn't set, so nothing can be drafted");
  const last = addDays(officeDate(), DAYS_AHEAD);
  const dates = (await openDates(DAYS_AHEAD)).filter((d) => d <= last);
  if (dates.length === 0) return 0;

  // In two goes: a week of slides and captions is a long answer, and what the
  // first half wrote is saved even if the second fails.
  let made = 0;
  for (let i = 0; i < dates.length; i += 4) made += await draftDates(dates.slice(i, i + 4));
  return made;
}

async function draftDates(dates: string[]): Promise<number> {
  const { data: recent, error } = await db()
    .from("marketing_posts").select("headline, theme, link").order("post_date", { ascending: false }).limit(30);
  if (error) throw error;

  // What is working out there, read weekly. Never fatal: a failed or missing
  // brief drafts exactly as this did before research existed, rather than
  // costing a week of posts because a search was rate limited.
  const brief = await readBrief().catch(() => null);

  // Shown what is already planned, the model writes it again anyway: a week
  // drafted in two goes came back four ideas across seven days. Naming the
  // pages as off limits is what it actually obeys. Six are always left free,
  // so a long history can never rule every page out.
  const spent = [...new Set((recent ?? []).map((r) => String(r.link)))];
  const offLimits = spent.slice(0, Math.max(0, Object.keys(PAGES).length - 6));

  const response = await client().messages.parse({
    model: MODEL,
    max_tokens: 20000,
    system: SYSTEM,
    output_config: { effort: "medium", format: zodOutputFormat(z.object({ posts: z.array(PostSchema) })) },
    messages: [{
      role: "user",
      content: [
        `Write exactly ${dates.length} posts, one per date, in this order:`,
        ...dates.map((d) => {
          const day = new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
          return `- ${day} ${d}: ${formatFor(d)}, for ${platformsFor(d).join(", ")}`;
        }),
        "",
        "Give each one a different audience, problem and page. Already posted or planned, so choose different ideas:",
        ...(recent ?? []).map((r) => `- ${r.theme}: ${r.headline} (${r.link})`),
        ...(offLimits.length
          ? ["", `Do not write about these pages again: ${offLimits.join(", ")}. Choose from the other pages above.`]
          : []),
        briefForPrompt(brief),
      ].join("\n"),
    }],
  });
  record(MODEL, response.usage);
  const posts = response.stop_reason === "refusal" ? null : response.parsed_output?.posts;
  if (!posts?.length) throw new MarketingError("The AI didn't return any posts. Try again.");

  const rows = posts.slice(0, dates.length).map((p, i) => ({
    post_date: dates[i], scheduled_at: postTime(dates[i]), ...tidy(p, platformsFor(dates[i]), formatFor(dates[i])), status: "draft",
  }));
  // A day another run filled meanwhile keeps what it has.
  const { data: made, error: insertErr } = await db()
    .from("marketing_posts").upsert(rows, { onConflict: "post_date", ignoreDuplicates: true }).select("id");
  if (insertErr) throw insertErr;
  return (made ?? []).length;
}

const EDITABLE: PostStatus[] = ["draft", "approved", "skipped"];

export async function savePost(
  id: string,
  edit: { headline?: string; subline?: string; slides?: Slide[]; voiceover?: string; captions?: Partial<Record<Platform, string>> },
): Promise<void> {
  const post = await getPost(id);
  const captions: Partial<Record<Platform, string>> = {};
  for (const { key, label, max } of PLATFORMS) {
    const text = (edit.captions?.[key] ?? post.captions[key] ?? "").trim();
    if (text.length > max) throw new MarketingError(`The ${label} caption is over its ${max} character limit`);
    if (text) captions[key] = text;
  }
  const headline = (edit.headline ?? post.headline).trim();
  if (!headline) throw new MarketingError("The graphic needs a headline");
  const slides = tidySlides(edit.slides ?? post.slides, post.format);
  if (post.format !== "image" && slides.length < 2) throw new MarketingError("Keep at least two slides after the first one");
  if (!Object.keys(captions).length) throw new MarketingError("Write a caption for at least one platform");
  // An edit is a new version, so it needs approving again.
  if (!(await claim(id, EDITABLE, "draft"))) throw new MarketingError("Take it off the schedule before editing it");
  await patch(id, {
    headline: cut(headline, 110), subline: cut(edit.subline ?? post.subline, 110), slides, captions,
    ...(post.format === "video" ? { voiceover: cut(edit.voiceover ?? post.voiceover ?? "", MAX_SAY) } : {}), approved_by: null, approved_at: null,
  });
}

export async function rewritePost(id: string, instruction: string): Promise<void> {
  if (!isAnalysisConfigured()) throw new MarketingError("ANTHROPIC_API_KEY isn't set, so nothing can be rewritten");
  const post = await getPost(id);
  if (!EDITABLE.includes(post.status)) throw new MarketingError("Take it off the schedule before editing it");
  const wanted = platformsFor(post.post_date);
  const response = await client().messages.parse({
    model: MODEL,
    max_tokens: 10000,
    system: SYSTEM,
    output_config: { effort: "medium", format: zodOutputFormat(PostSchema) },
    messages: [{
      role: "user",
      content: `Rewrite this ${post.format} post for ${wanted.join(", ")}.\n\n${JSON.stringify({
        angle: post.angle, theme: post.theme, headline: post.headline, subline: post.subline, voiceover: post.voiceover, slides: post.slides, page: post.link,
        captions: Object.fromEntries(Object.entries(post.captions).map(([p, c]) => [p, takeApart(c).text])),
      })}\n\nWhat to change: ${instruction}`,
    }],
  });
  record(MODEL, response.usage);
  const next = response.stop_reason === "refusal" ? null : response.parsed_output;
  if (!next) throw new MarketingError("The AI didn't return a rewrite. Try different wording.");
  if (!(await claim(id, EDITABLE, "draft"))) throw new MarketingError("That post changed while it was being rewritten");
  await patch(id, { ...tidy(next, wanted, post.format), approved_by: null, approved_at: null });
}

// ── Approving and publishing ─────────────────────────────────────────────

export async function approvePost(id: string, actor: string): Promise<{ note: string }> {
  if (!(await claim(id, ["draft"], "approved"))) throw new MarketingError("That post has already been dealt with");
  await patch(id, { approved_by: actor, approved_at: now() });
  if (!isBufferConfigured()) return { note: "Approved. It will be scheduled once Buffer is connected." };
  return publish(id);
}

/** Draws and uploads what each network needs, once each however many networks share it. */
function assetMaker(post: MarketingPost) {
  const uploads = new Map<string, Promise<BufferAsset[]>>();
  const name = `atlantis-${post.post_date}`;
  const titles = [post.headline, ...post.slides.map((s) => s.title)];
  let slides: Promise<Buffer[]> | undefined;
  const allSlides = () => (slides ??= renderSlides(post));

  async function make(kind: ReturnType<typeof mediaFor>, org: string): Promise<BufferAsset[]> {
    const image = async (png: Buffer, i: number): Promise<BufferAsset> => ({
      image: { id: await uploadAsset(png, `${name}-${i + 1}.png`, org), metadata: { altText: titles[i] } },
    });
    switch (kind) {
      case "cover":    return [await image(await renderSlide(post), 0)];
      case "images":   return Promise.all((await allSlides()).map(image));
      case "document": return [{ document: { id: await uploadAsset(slidesToPdf(await allSlides()), `${name}.pdf`, org), title: post.headline } }];
      case "video":    return [{ video: { id: await uploadAsset(await renderVideo(post), `${name}.mp4`, org) } }];
    }
  }
  return (channel: BufferChannel): Promise<BufferAsset[]> => {
    const kind = mediaFor(channel.service, post.format);
    const key = `${kind}:${channel.organizationId}`;
    let made = uploads.get(key);
    if (!made) uploads.set(key, (made = make(kind, channel.organizationId)));
    return made;
  };
}

/** Hands an approved post to Buffer, one platform at a time. */
export async function publish(id: string): Promise<{ note: string }> {
  if (!isBufferConfigured()) throw new MarketingError("Buffer isn't connected yet");
  const post = await getPost(id);
  // Buffer rejects a time that has gone, and a few minutes covers the uploads.
  if (new Date(post.scheduled_at).getTime() < Date.now() + 5 * 60_000) {
    throw new MarketingError("Its time has passed. Move it to a later day first.");
  }
  const [channels, { channels: chosen = {} }] = await Promise.all([listChannels(), readSettings()]);
  const targets: BufferChannel[] = [];
  for (const service of Object.keys(post.captions) as Platform[]) {
    const channel = pickChannel(service, channels, chosen);
    if (channel === "choose") throw new MarketingError(`Choose which ${platformLabel(service)} account to use first`);
    if (channel) targets.push(channel);
  }
  if (!targets.length) throw new MarketingError("None of this post's platforms are connected in Buffer");
  // Recorded before anything is handed over, so a problem with the voice stops
  // the whole post rather than leaving it on some networks and not others.
  if (post.format === "video") await narrate(post);
  if (!(await claim(id, ["approved", "attention"], "sending"))) throw new MarketingError("That post is already being scheduled");

  let deliveries: Delivery[] = post.deliveries;
  try {
    const assetsFor = assetMaker(post);
    for (const channel of targets) {
      const before = deliveries.find((d) => d.platform === channel.service);
      // Buffer has it, or might: creating it again could post it twice.
      if (before && (before.bufferId || before.state === "unknown")) continue;
      let result: Delivery;
      let creating = false;
      try {
        const assets = await assetsFor(channel);
        creating = true;
        const bufferId = await createPost({
          channel, text: post.captions[channel.service]!, title: post.headline, dueAt: post.scheduled_at, link: post.link, assets,
          aiVoice: post.format === "video" && isVoiceConfigured(),
        });
        result = { platform: channel.service, bufferId, state: "scheduled" };
      } catch (err) {
        const message = err instanceof Error ? err.message : "failed";
        const unsure = creating && !(err instanceof BufferRefused);
        result = {
          platform: channel.service,
          state: unsure ? "unknown" : "error",
          error: unsure ? `No clear answer from Buffer (${message}). Check there before posting it by hand.` : message,
        };
      }
      deliveries = [...deliveries.filter((d) => d.platform !== channel.service), result];
      await patch(id, { deliveries });
    }
  } finally {
    await patch(id, { status: deliveries.length && deliveries.every((d) => d.bufferId) ? "scheduled" : "attention", deliveries });
  }
  const ok = deliveries.filter((d) => d.bufferId).length;
  return { note: ok === deliveries.length ? `Scheduled on ${ok} platform${ok === 1 ? "" : "s"}` : `Scheduled on ${ok} of ${deliveries.length}. See the post for what went wrong.` };
}

/** Takes a post back from Buffer before it goes out. */
export async function unschedule(id: string): Promise<{ note: string }> {
  if (!(await claim(id, ["scheduled", "attention"], "sending"))) throw new MarketingError("That post isn't scheduled");
  let { deliveries } = await getPost(id);
  let status: PostStatus = "attention";
  try {
    for (const d of deliveries) {
      if (d.bufferId && (await readPost(d.bufferId)).state === "sent") throw new MarketingError("It has already gone out");
    }
    for (const d of deliveries) {
      if (d.bufferId) await deletePost(d.bufferId);
      if (d.state !== "unknown") deliveries = deliveries.filter((x) => x !== d);
    }
    // Buffer may still hold one it never confirmed. Setting the post aside,
    // rather than back to draft, stops that one being created twice.
    status = deliveries.some((d) => d.state === "unknown") ? "skipped" : "draft";
  } finally {
    await patch(id, { status, deliveries, ...(status === "draft" ? { approved_by: null, approved_at: null } : {}) });
  }
  return {
    note: status === "draft" ? "Taken off the schedule"
      : "Set aside. One platform never confirmed, so check Buffer and remove it there if it shows up.",
  };
}

export async function skipPost(id: string): Promise<void> {
  if (!(await claim(id, ["draft", "approved"], "skipped"))) throw new MarketingError("Take it off the schedule first");
}

/** Moves a post that never went out to the next open day. */
export async function movePost(id: string): Promise<string> {
  const post = await getPost(id);
  if (!EDITABLE.includes(post.status)) throw new MarketingError("Take it off the schedule before moving it");
  const [date] = await openDates(1);
  const spare = takeApart(Object.values(post.captions)[0] ?? "");
  // The new day may go to platforms the old one didn't.
  const captions = Object.fromEntries(
    platformsFor(date).map((p) => [p, post.captions[p] ?? composeCaption(spare.text, post.link, spare.tags, p, PLATFORMS.find((x) => x.key === p)!.max)]),
  );
  // Text nobody has read for that platform goes back for approval.
  const same = Object.keys(captions).every((p) => post.captions[p as Platform]);
  await patch(id, {
    post_date: date, scheduled_at: postTime(date), captions,
    status: post.status === "approved" && same ? "approved" : "draft",
  });
  return date;
}

/** Asks Buffer about posts whose time has come. */
export async function syncDeliveries(): Promise<number> {
  if (!isBufferConfigured()) return 0;
  const { data, error } = await db()
    .from("marketing_posts").select("*").in("status", ["scheduled", "attention"])
    .lte("scheduled_at", now()).gte("scheduled_at", new Date(Date.now() - 14 * 86_400_000).toISOString());
  if (error) throw error;
  let changed = 0;
  for (const post of (data ?? []) as MarketingPost[]) {
    if (!post.deliveries.some((d) => d.bufferId && d.state === "scheduled")) continue;
    const deliveries = await Promise.all(post.deliveries.map(async (d) => {
      if (!d.bufferId || d.state !== "scheduled") return d;
      return readPost(d.bufferId).then((r) => ({ ...d, ...r })).catch(() => d);
    }));
    const status: PostStatus = deliveries.every((d) => d.state === "sent") ? "published"
      : deliveries.some((d) => d.state === "error" || d.state === "unknown") ? "attention" : "scheduled";
    await patch(post.id, { deliveries, status });
    changed += 1;
  }
  return changed;
}

/** The daily job: pick up what was approved, see what went out, fill the week ahead. */
export async function runDaily() {
  const out = { started: false, scheduled: 0, synced: 0, drafted: 0, notes: [] as string[] };
  const { data, error } = await db().from("marketing_posts").select("id, status, updated_at, scheduled_at").order("scheduled_at");
  const began = Date.now();
  if (error) throw error;
  // Nothing runs, or costs anything, until somebody has started the calendar.
  if (!data?.length) return out;
  out.started = true;
  for (const row of data) {
    // A run cut off half way. What Buffer took is on the row, but the last one may not be.
    if (row.status === "sending" && Date.now() - new Date(row.updated_at).getTime() > 15 * 60_000) {
      await claim(row.id, ["sending"], "attention");
      out.notes.push("a post was interrupted while being scheduled");
    }
    // Each one may have a video to make. Soonest first, and the rest wait for
    // tomorrow's run rather than being cut off half way.
    if (Date.now() - began > 120_000) continue;
    if (row.status === "approved" && isBufferConfigured() && new Date(row.scheduled_at).getTime() > Date.now() + 5 * 60_000) {
      try { await publish(row.id); out.scheduled += 1; } catch (e) { out.notes.push((e as Error).message); }
    }
  }
  try { out.synced = await syncDeliveries(); } catch (e) { out.notes.push(`sync: ${(e as Error).message}`); }

  // Research before drafting, so the week being written is shaped by it.
  // Weekly, because what makes a hook work does not turn over in a day and
  // this runs every morning.
  try {
    const held = await readBrief();
    if (isStale(held)) {
      const fresh = await refreshBrief();
      out.notes.push(`researched what is working (${fresh.sources.length} sources, $${fresh.costUsd.toFixed(2)})`);
    }
  } catch (e) {
    // Drafting still runs. A week-old brief, or none, beats no posts.
    out.notes.push(`research: ${(e as Error).message}`);
  }

  try { out.drafted = await draftAhead(); } catch (e) { out.notes.push(`drafting: ${(e as Error).message}`); }
  return out;
}
