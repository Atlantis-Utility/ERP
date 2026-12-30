import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import type { MarketingPost } from "./types";

export type Artwork = Pick<MarketingPost, "headline" | "subline" | "theme" | "format" | "slides" | "voiceover" | "link">;

export const SQUARE = { width: 1080, height: 1080 };
export const TALL = { width: 1080, height: 1920 };

/** A video is drawn in layers so its words can arrive one after another. */
type Layer = "all" | "base" | "title" | "body";

const DIR = path.join(process.cwd(), "lib/marketing");

let fonts: Promise<{ name: string; data: Buffer; weight: 500 | 700 | 800; style: "normal" }[]> | undefined;
/** The app's own pair: LINE Seed for titles, Manrope for the rest. */
function loadFonts() {
  fonts ??= Promise.all(([
    ["Manrope", 500, "manrope-latin-500-normal.woff"],
    ["Manrope", 800, "manrope-latin-800-normal.woff"],
    ["LINE Seed", 700, "line-seed-jp-latin-700-normal.woff"],
  ] as const).map(async ([name, weight, file]) => ({
    name, weight, style: "normal" as const, data: await readFile(path.join(DIR, "fonts", file)),
  })));
  return fonts;
}

let logos: Promise<{ dark: string; light: string }> | undefined;
/**
 * The company logo, for a dark and a light background. Both are the same
 * drawing: an orange arc with the wordmark beside it, and only the wordmark
 * changes colour. The light one used to be a flat black PNG from the old
 * navy brand, so every second slide of a carousel dropped the orange.
 */
function loadLogos() {
  logos ??= Promise.all([
    readFile(path.join(DIR, "brand/logo-on-dark.svg")),
    readFile(path.join(DIR, "brand/logo-on-light.svg")),
  ]).then(([dark, light]) => ({
    dark: `data:image/svg+xml;base64,${dark.toString("base64")}`,
    light: `data:image/svg+xml;base64,${light.toString("base64")}`,
  }));
  return logos;
}

/**
 * Three looks, each a lit surface rather than a flat fill: the brand orange
 * arrives as a glow from one corner, and the arc of the logo sits large and
 * faint behind the words. Flat #121010 read as a slide template; this reads
 * as a thing somebody made.
 */
const LOOKS = {
  // The first one has to stop a thumb, so it is the dark one.
  cover: {
    background: "radial-gradient(90% 65% at 88% 4%, #58200a 0%, #2a1410 38%, #141010 72%, #0e0c0c 100%)",
    title: "#fbf7f4", body: "#cdc2bb", accent: "#ff8a58", logo: "dark" as const,
    chip: "rgba(255,122,69,0.14)", rule: "linear-gradient(90deg, #df3700 0%, #f3a600 100%)",
    hair: "rgba(251,247,244,0.14)", ink: "#ff8a58", wash: 0.34,
  },
  inner: {
    background: "radial-gradient(85% 60% at 6% 0%, #fff4ec 0%, #fdf8f5 44%, #f7f0eb 100%)",
    title: "#161210", body: "#6b625e", accent: "#c43000", logo: "light" as const,
    chip: "rgba(223,55,0,0.08)", rule: "linear-gradient(90deg, #df3700 0%, #f3a600 100%)",
    hair: "rgba(22,18,16,0.12)", ink: "#df3700", wash: 0.22,
  },
  close: {
    background: "radial-gradient(95% 70% at 50% 108%, #6a2708 0%, #311610 40%, #151010 76%, #0e0c0c 100%)",
    title: "#ff8a58", body: "#fbf7f4", accent: "#ff8a58", logo: "dark" as const,
    chip: "rgba(255,122,69,0.16)", rule: "linear-gradient(90deg, #f3a600 0%, #df3700 100%)",
    hair: "rgba(251,247,244,0.16)", ink: "#ffa070", wash: 0.36,
  },
} as const;

export const slideCount = (post: Artwork) => 1 + (post.format === "image" ? 0 : post.slides.length);

function titleSize(text: string, tall: boolean) {
  const n = text.length;
  return (n > 80 ? 68 : n > 55 ? 80 : n > 32 ? 96 : 116) + (tall ? 6 : 0);
}

/** One graphic: the post's only one, a carousel slide, or a video scene. */
export async function renderSlide(
  post: Artwork, index = 0, size: { width: number; height: number } = SQUARE, layer: Layer = "all",
): Promise<Buffer> {
  const count = slideCount(post);
  const slide = index === 0 ? { title: post.headline, body: post.subline } : post.slides[index - 1];
  const last = index > 0 && index === count - 1;
  const look = index === 0 ? LOOKS.cover : last ? LOOKS.close : LOOKS.inner;
  const tall = size.height > size.width;
  const shown = (part: Layer) => (layer === "all" || layer === part ? 1 : 0);
  const corner = post.format !== "carousel" ? "" : index === 0 ? "Swipe" : `${index + 1} / ${count}`;
  const page = post.link === "/" ? "" : post.link;
  // Tracking is a ratio of the size, not a fixed nudge: -2.5px closed up a
  // 68px line and left the word gaps of a 116px one looking like tabs.
  const size1 = titleSize(slide.title, tall);

  const art = await loadLogos();
  /*
   * The logo is concentric arcs, so the backdrop is concentric rings, bled
   * off the bottom-right corner. Drawn rather than placed: the logo scaled
   * up to this size shows the flat ends of its strokes, which read as a
   * shape nobody finished. A ring has no ends.
   */
  const ring = (n: number) => {
    const d = (tall ? 1180 : 920) + n * (tall ? 340 : 270);
    return {
      position: "absolute" as const, right: -d * 0.5, bottom: -d * 0.34,
      width: d, height: d, borderRadius: d / 2,
      border: `${tall ? 3 : 2}px solid ${look.ink}`, opacity: look.wash * (1 - n * 0.22),
    };
  };

  const image = new ImageResponse(
    (
      <div
        style={{
          width: "100%", height: "100%", display: "flex", position: "relative",
          background: shown("base") ? look.background : "transparent", fontFamily: "Manrope", fontWeight: 500,
        }}
      >
        {shown("base") === 1 && [0, 1, 2].map((n) => <div key={n} style={{ display: "flex", ...ring(n) }} />)}
        <div
          style={{
            width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between",
            // TikTok and Reels lay their own buttons over the top, the bottom and the right-hand edge.
            padding: tall ? "250px 150px 420px 90px" : 84,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", opacity: shown("base") }}>
            <div
              style={{
                display: "flex", alignItems: "center", height: 62, padding: "0 30px", borderRadius: 31,
                background: look.chip, fontSize: 30, fontWeight: 800, letterSpacing: 0.4, color: look.accent,
              }}
            >
              {post.theme}
            </div>
            {corner ? (
              <div style={{ display: "flex", fontSize: 30, fontWeight: 800, letterSpacing: 0.6, color: look.accent }}>{corner}</div>
            ) : null}
          </div>
          {/*
            The words and the sign-off are one block at the foot, not two
            thirds of a space-between: centred, the text left a hole between
            itself and the logo on every slide that ran short.
          */}
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", width: 132, height: 10, borderRadius: 5, marginBottom: 44, background: look.rule, opacity: shown("base") }} />
            <div style={{ display: "flex", fontSize: size1, fontFamily: "LINE Seed", fontWeight: 700, lineHeight: 1.1, letterSpacing: -size1 * 0.022, color: look.title, opacity: shown("title") }}>
              {slide.title}
            </div>
            <div style={{ display: "flex", marginTop: 34, fontSize: tall ? 52 : 44, lineHeight: 1.35, color: look.body, opacity: shown("body") }}>
              {slide.body}
            </div>
            <div style={{ display: "flex", height: 1, marginTop: 62, background: look.hair, opacity: shown("base") }} />
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 34, fontSize: 32, color: look.body, opacity: shown("base") }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- drawn into a picture, not a page */}
              <img alt="" src={art[look.logo]} width={tall ? 247 : 196} height={tall ? 151 : 120} />
              <div style={{ display: "flex", fontSize: page.length > 24 ? 24 : 30, letterSpacing: 0.2 }}>
                {tall ? "" : `atlantisutility.com${last ? page : ""}`}
              </div>
            </div>
          </div>
        </div>
      </div>
    ),
    { ...size, fonts: await loadFonts() },
  );
  return Buffer.from(await image.arrayBuffer());
}
