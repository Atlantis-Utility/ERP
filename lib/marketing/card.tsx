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
    readFile(path.join(DIR, "brand/logo-on-dark.svg")), readFile(path.join(DIR, "brand/logo-on-light.svg")),
  ]).then(([dark, light]) => ({
    dark: `data:image/svg+xml;base64,${dark.toString("base64")}`, light: `data:image/svg+xml;base64,${light.toString("base64")}`,
  }));
  return logos;
}

const LOOKS = {
  // The first one has to stop a thumb, so it is the dark one.
  cover: { background: "#121010", title: "#f7f2ef", body: "#d0c6c0", accent: "#ff7a45", mark: "#df3700", logo: "dark" },
  inner: { background: "#fcf7f4", title: "#161210", body: "#6b625e", accent: "#c43000", mark: "#df3700", logo: "light" },
  close: { background: "#121010", title: "#ff7a45", body: "#f7f2ef", accent: "#ff7a45", mark: "#df3700", logo: "dark" },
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

  const image = new ImageResponse(
    (
      <div
        style={{
          width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between",
          // TikTok and Reels lay their own buttons over the top, the bottom and the right-hand edge.
          padding: tall ? "250px 150px 420px 90px" : 84,
          background: shown("base") ? look.background : "transparent", fontFamily: "Manrope", fontWeight: 500,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 32, fontWeight: 800, color: look.accent, opacity: shown("base") }}>
          <div style={{ display: "flex" }}>{post.theme}</div>
          <div style={{ display: "flex" }}>{corner}</div>
        </div>
        {/*
          The words and the sign-off are one block at the foot, not two
          thirds of a space-between: centred, the text left a hole between
          itself and the logo on every slide that ran short.
        */}
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", width: 110, height: 12, borderRadius: 6, marginBottom: 40, background: look.mark, opacity: shown("base") }} />
          <div style={{ display: "flex", fontSize: size1, fontFamily: "LINE Seed", fontWeight: 700, lineHeight: 1.12, letterSpacing: -size1 * 0.022, color: look.title, opacity: shown("title") }}>
            {slide.title}
          </div>
          <div style={{ display: "flex", marginTop: 36, fontSize: tall ? 52 : 44, lineHeight: 1.35, color: look.body, opacity: shown("body") }}>
            {slide.body}
          </div>
          <div style={{ display: "flex", height: 2, marginTop: 64, background: look.title, opacity: shown("base") ? 0.14 : 0 }} />
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 34, fontSize: 32, color: look.body, opacity: shown("base") }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- drawn into a picture, not a page */}
            <img alt="" src={(await loadLogos())[look.logo]} width={tall ? 247 : 196} height={tall ? 151 : 120} />
            <div style={{ display: "flex", fontSize: page.length > 24 ? 24 : 30 }}>{tall ? "" : `atlantisutility.com${last ? page : ""}`}</div>
          </div>
        </div>
      </div>
    ),
    { ...size, fonts: await loadFonts() },
  );
  return Buffer.from(await image.arrayBuffer());
}
