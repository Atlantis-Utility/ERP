import { createHash } from "node:crypto";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { MarketingError } from "./errors";
import { readSettings } from "./settings";
import type { MarketingPost, Voice } from "./types";

/**
 * The narrator: Azure AI Speech, neural voices.
 *
 * Azure doesn't say when each word falls, so each scene's line is recorded
 * on its own and joined here with a breath between them. That is what lets
 * the scenes be cut to the voice.
 *
 * Every recording is kept. The same words never sound quite the same twice,
 * so without that the video published would not be the one that was approved,
 * and each viewing would use up more of the free allowance.
 *
 * Needs AZURE_SPEECH_KEY and AZURE_SPEECH_REGION, from a Speech resource on
 * the free F0 tier: half a million characters a month, which a week of
 * videos uses about one per cent of. Without a key the videos are silent.
 * Server only.
 */
const FORMAT = "riff-24khz-16bit-mono-pcm";
const BUCKET = "marketing-voice";
/** The breath between two lines, in seconds. */
const PAUSE = 0.45;
const SAMPLE = "Hi there. If you're hearing this, somebody actually picked up the phone.";

const region = () => (process.env.AZURE_SPEECH_REGION ?? "").trim().toLowerCase();
const key = () => (process.env.AZURE_SPEECH_KEY ?? "").trim();
export const isVoiceConfigured = () => Boolean(key() && region());

const host = (what: "tts" | "list") =>
  `https://${region()}.tts.speech.microsoft.com/cognitiveservices/${what === "tts" ? "v1" : "voices/list"}`;

/** Azure says no to an unknown region by not resolving at all, so name it. */
function refuse(status: number): never {
  if (status === 401 || status === 403) throw new MarketingError("Azure didn't allow that. Check AZURE_SPEECH_KEY and that AZURE_SPEECH_REGION matches the resource.");
  if (status === 429) throw new MarketingError("Azure's voice limit is used up for now. Try again in a minute.");
  if (status === 400) throw new MarketingError("Azure refused the voice-over. The chosen voice may not exist in that region.");
  throw new MarketingError("Azure couldn't make the voice-over. Try again in a moment.");
}

type Script = Pick<MarketingPost, "headline" | "subline" | "slides" | "voiceover">;

export interface Narration {
  /** WAV. */
  audio: Buffer;
  /** Where each scene's line starts and stops, in seconds. */
  lines: { start: number; end: number }[];
}

/** What is said over each scene. A scene with no line of its own has its words read out. */
export function scriptFor(post: Script): string[] {
  // Stage directions are for actors. This one would read them aloud.
  const clean = (s: string) => s.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  return [{ title: post.headline, body: post.subline, say: post.voiceover }, ...post.slides]
    .map((s) => clean(s.say ?? "") || clean(`${s.title} ${s.body}`));
}

/** One line, spoken. Azure answers with the WAV itself, not JSON around it. */
async function speak(voice: string, text: string): Promise<Buffer> {
  // SSML is XML: an apostrophe or an ampersand in the script would end the
  // document early and Azure would read the fragment that survived.
  const safe = text.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const res = await fetch(host("tts"), {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": key(),
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": FORMAT,
      "User-Agent": "atlantis-marketing",
    },
    body: `<speak version="1.0" xml:lang="en-US"><voice name="${voice}">${safe}</voice></speak>`,
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    console.error("[marketing:voice]", res.status, (await res.text().catch(() => "")).slice(0, 200));
    refuse(res.status);
  }
  return Buffer.from(await res.arrayBuffer());
}

/** The voices to choose from: the neural ones Azure speaks US English in. */
export async function listVoices(): Promise<Voice[]> {
  const res = await fetch(host("list"), {
    headers: { "Ocp-Apim-Subscription-Key": key(), "User-Agent": "atlantis-marketing" },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) refuse(res.status);
  const all = (await res.json()) as { ShortName: string; Locale: string; Gender?: string; VoiceType?: string }[];
  return all
    .filter((v) => v.Locale === "en-US" && v.VoiceType === "Neural")
    .map((v) => ({
      // en-US-AvaNeural -> Ava
      id: v.ShortName,
      name: v.ShortName.replace(/^en-US-/, "").replace(/(Multilingual)?Neural$/, ""),
      about: /^(fe)?male$/i.test(v.Gender ?? "") ? v.Gender!.toLowerCase() : "",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The samples inside a WAV file, without the quiet at either end. 16-bit mono. */
export function speechIn(wav: Buffer): { rate: number; pcm: Buffer } {
  const bad = new MarketingError("The voice-over came back empty or unreadable. Try again.");
  if (wav.length < 44 || wav.toString("latin1", 0, 4) !== "RIFF") throw bad;
  let rate = 0;
  let data: Buffer | null = null;
  for (let at = 12; at + 8 <= wav.length && !data;) {
    const id = wav.toString("latin1", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === "fmt ") rate = wav.readUInt32LE(at + 12);
    if (id === "data") data = wav.subarray(at + 8, Math.min(at + 8 + size, wav.length));
    at += 8 + size + (size % 2);
  }
  if (!data || !rate) throw bad;
  const count = Math.floor(data.length / 2);
  const loud = (i: number) => Math.abs(data.readInt16LE(i * 2)) > 330;
  let from = 0;
  let to = count - 1;
  while (from < count && !loud(from)) from++;
  while (to > from && !loud(to)) to--;
  if (from >= to) throw bad;
  // A little either side, so soft first and last sounds aren't clipped.
  const edge = Math.round(rate * 0.06);
  return { rate, pcm: data.subarray(Math.max(0, from - edge) * 2, Math.min(count, to + 1 + edge) * 2) };
}

/** One recording from several lines, and where each one falls in it. */
export function joinLines(wavs: Buffer[]): Narration {
  const parts = wavs.map(speechIn);
  const { rate } = parts[0];
  if (parts.some((p) => p.rate !== rate)) throw new MarketingError("The voice-over came back in pieces that don't match. Try again.");
  const breath = Buffer.alloc(Math.round(rate * PAUSE) * 2);
  const chunks: Buffer[] = [];
  const lines: Narration["lines"] = [];
  let bytes = 0;
  parts.forEach(({ pcm }, i) => {
    if (i) { chunks.push(breath); bytes += breath.length; }
    chunks.push(pcm);
    lines.push({ start: bytes / 2 / rate, end: (bytes + pcm.length) / 2 / rate });
    bytes += pcm.length;
  });
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1"); header.writeUInt32LE(36 + bytes, 4); header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1"); header.writeUInt32LE(bytes, 40);
  return { audio: Buffer.concat([header, ...chunks]), lines };
}

/** Says the lines in a voice, or finds the recording from the last time. */
async function recorded(voice: string, lines: string[]): Promise<Narration> {
  const files = createServiceRoleClient().storage.from(BUCKET);
  const name = `${createHash("sha256").update(JSON.stringify([voice, lines])).digest("hex")}.json`;
  const { data: kept } = await files.download(name);
  if (kept) {
    const take = JSON.parse(await kept.text()) as { audio: string; lines: Narration["lines"] };
    return { audio: Buffer.from(take.audio, "base64"), lines: take.lines };
  }

  const wavs = await Promise.all(lines.map((text) => speak(voice, text)));
  const take = joinLines(wavs);

  const json = JSON.stringify({ audio: take.audio.toString("base64"), lines: take.lines });
  const save = () => files.upload(name, json, { contentType: "application/json", upsert: true });
  let { error } = await save();
  if (error) {
    // The first recording ever: nothing has made the bucket yet.
    await createServiceRoleClient().storage.createBucket(BUCKET, { public: false });
    ({ error } = await save());
  }
  if (error) {
    console.error("[marketing:voice] saving", error);
    throw new MarketingError("The voice-over was made but couldn't be saved. Try again.");
  }
  return take;
}

/** The voice-over for a video, or null when no key is set. */
export async function narrate(post: Script): Promise<Narration | null> {
  if (!isVoiceConfigured()) return null;
  const { voice } = await readSettings();
  if (!voice) throw new MarketingError("Choose a voice for the videos first, at the top of Social posts");
  return recorded(voice, scriptFor(post));
}

/** A voice saying one short line, to choose by. */
export async function voiceSample(voice: string): Promise<Buffer> {
  if (!isVoiceConfigured()) throw new MarketingError("AZURE_SPEECH_KEY isn't set");
  if (!/^en-US-[A-Za-z]+Neural$/.test(voice)) throw new MarketingError("Choose a voice from the list");
  return (await recorded(voice, [SAMPLE])).audio;
}
