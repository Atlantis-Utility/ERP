import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";
import { jsPDF } from "jspdf";
import { narrate, type Narration } from "./voice";
import { renderSlide, slideCount, SQUARE, TALL, type Artwork } from "./card";

const run = promisify(execFile);
const FPS = 30;
/** How long one scene slides over the last. */
const CUT = 0.4;
/** Nothing in a scene moves after this, so the rest of it is one held frame. */
const SETTLED = 1.6;

/** Every slide of a carousel, in order. */
export async function renderSlides(post: Artwork): Promise<Buffer[]> {
  return Promise.all(Array.from({ length: slideCount(post) }, (_, i) => renderSlide(post, i)));
}

/** LinkedIn's carousel is a PDF with a slide to a page. */
export function slidesToPdf(slides: Buffer[]): Buffer {
  const pdf = new jsPDF({ unit: "px", format: [SQUARE.width, SQUARE.height], compress: true, hotfixes: ["px_scaling"] });
  slides.forEach((png, i) => {
    if (i) pdf.addPage([SQUARE.width, SQUARE.height]);
    pdf.addImage(png, "PNG", 0, 0, SQUARE.width, SQUARE.height, undefined, "FAST");
  });
  return Buffer.from(pdf.output("arraybuffer"));
}

/** Long enough to read twice, short enough to keep watching. */
export function sceneSeconds(text: string): number {
  return Math.min(5.5, Math.max(2.8, 1.5 + text.trim().split(/\s+/).length * 0.24));
}

/**
 * How long each scene is on screen when somebody is talking over it: from the
 * middle of the pause before its line to the middle of the pause after.
 */
export function voiceCuts(lines: Narration["lines"]) {
  return lines.map((line, i) => {
    const from = i ? (lines[i - 1].end + line.start) / 2 : 0;
    const next = lines[i + 1];
    const to = next ? (line.end + next.start) / 2 : line.end + 0.2;
    // The last scene stays up a moment after the voice stops.
    return { from, to, seconds: Math.max(to - from + (next ? 0 : 1.2), 2.2) };
  });
}

/**
 * A vertical video of the post: each scene's title lands, then its second
 * line, with the voice-over on top when there is one.
 */
export async function renderVideo(post: Artwork): Promise<Buffer> {
  if (!ffmpegPath) throw new Error("The video encoder isn't installed on this server");
  const voice = await narrate(post);
  const cuts = voice && voiceCuts(voice.lines);
  const dir = await mkdtemp(path.join(tmpdir(), "marketing-"));
  try {
    const count = slideCount(post);
    // Each scene but the last also covers the slide into the next one.
    const seconds = cuts ? cuts.map((c, i) => c.seconds + (i < count - 1 ? CUT : 0)) : [{ title: post.headline, body: post.subline }, ...post.slides].slice(0, count)
      .map((s) => sceneSeconds(`${s.title} ${s.body}`));
    const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
    const filters: string[] = [];

    for (let i = 0; i < count; i++) {
      const layers = await Promise.all((["base", "title", "body"] as const).map((l) => renderSlide(post, i, TALL, l)));
      for (const [n, png] of layers.entries()) {
        const file = path.join(dir, `${i}-${n}.png`);
        await writeFile(file, png);
        args.push("-loop", "1", "-framerate", String(FPS), "-t", String(SETTLED), "-i", file);
      }
      const rise = (from: number) => `if(lt(t,${from}),60,if(lt(t,${from + 0.5}),60*pow(1-(t-${from})/0.5,3),0))`;
      const at = i * 3;
      // The opening line is there from the first frame, which is also the thumbnail.
      const title = i === 0 ? { fade: "null", y: "0" } : { fade: `fade=in:st=${CUT}:d=0.35:alpha=1`, y: rise(CUT) };
      filters.push(
        `[${at + 1}:v]format=rgba,${title.fade}[t${i}]`,
        `[${at + 2}:v]format=rgba,fade=in:st=1:d=0.35:alpha=1[b${i}]`,
        `[${at}:v][t${i}]overlay=0:'${title.y}'[u${i}]`,
        `[u${i}][b${i}]overlay=0:'${rise(1)}',format=yuv420p,fps=${FPS},tpad=stop_mode=clone:stop_duration=${(seconds[i] - SETTLED).toFixed(2)},settb=AVTB[s${i}]`,
      );
    }
    let last = "s0";
    let length = seconds[0];
    for (let i = 1; i < count; i++) {
      filters.push(`[${last}][s${i}]xfade=transition=slideup:duration=${CUT}:offset=${(length - CUT).toFixed(2)}[x${i}]`);
      last = `x${i}`;
      length += seconds[i] - CUT;
    }
    const file = path.join(dir, "post.mp4");
    const track = `${count * 3}:a`;
    if (voice && cuts) {
      const take = path.join(dir, "voice.wav");
      await writeFile(take, voice.audio);
      args.push("-i", take);
      filters.push(
        `[${track}]asplit=${count}${cuts.map((_, i) => `[v${i}]`).join("")}`,
        ...cuts.map((c, i) => `[v${i}]atrim=${c.from.toFixed(3)}:${c.to.toFixed(3)},asetpts=PTS-STARTPTS,apad=whole_dur=${c.seconds.toFixed(3)}[p${i}]`),
        // As loud as everything else in the feed.
        `${cuts.map((_, i) => `[p${i}]`).join("")}concat=n=${count}:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100,aformat=channel_layouts=stereo[voice]`,
      );
    } else {
      // Some networks turn away a file with no audio track, so it carries a silent one.
      args.push("-f", "lavfi", "-t", length.toFixed(2), "-i", "anullsrc=r=44100:cl=stereo");
    }
    args.push(
      "-filter_complex", filters.join(";"), "-map", `[${last}]`, "-map", voice ? "[voice]" : track,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-r", String(FPS),
      "-c:a", "aac", "-b:a", voice ? "160k" : "96k", "-movflags", "+faststart", "-t", length.toFixed(2), file,
    );
    try {
      await run(ffmpegPath, args, { timeout: 200_000, maxBuffer: 1024 * 1024 });
    } catch (err) {
      console.error("[marketing:video]", (err as { stderr?: string }).stderr || err);
      throw new Error("The video couldn't be made. Try again, or use Ask for changes.");
    }
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
