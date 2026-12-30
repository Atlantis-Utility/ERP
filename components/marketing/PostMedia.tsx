"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Play } from "lucide-react";
import type { MarketingPost } from "@/lib/marketing/types";

/** What will be published: the graphic, the carousel to swipe through, or the video to play. */
export default function PostMedia({ post }: { post: MarketingPost }) {
  const [slide, setSlide] = useState(0);
  const [video, setVideo] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "making">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const count = post.format === "carousel" ? post.slides.length + 1 : 1;
  const version = encodeURIComponent(`${post.updated_at ?? ""}${post.headline}`);

  useEffect(() => () => { if (video) URL.revokeObjectURL(video); }, [video]);

  async function play() {
    setState("making");
    setProblem(null);
    try {
      const res = await fetch(`/api/marketing/posts/${post.id}/video`, { cache: "no-store" });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error);
      setVideo(URL.createObjectURL(await res.blob()));
    } catch (err) {
      setProblem((err as Error).message || "The video couldn't be made. Try again.");
    }
    setState("idle");
  }

  return (
    <div className="w-full self-start sm:w-52">
      {video ? (
        <video src={video} controls autoPlay playsInline className="aspect-[9/16] w-full rounded-xl border border-line" />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- drawn per request behind sign-in, so the optimizer can't fetch it
        <img
          src={`/api/marketing/posts/${post.id}/image?slide=${slide}&v=${version}`}
          alt={slide === 0 ? `Graphic: ${post.headline}` : `Slide ${slide + 1}: ${post.slides[slide - 1].title}`}
          className="aspect-square w-full rounded-xl border border-line"
        />
      )}
      {count > 1 && (
        <div className="mt-2 flex items-center justify-between">
          <button type="button" aria-label="Previous slide" className="btn btn-secondary btn-icon btn-sm" disabled={slide === 0} onClick={() => setSlide(slide - 1)}><ChevronLeft className="h-3.5 w-3.5" /></button>
          <span className="text-[12px] tabular-nums text-fg-muted">{slide + 1} of {count}</span>
          <button type="button" aria-label="Next slide" className="btn btn-secondary btn-icon btn-sm" disabled={slide === count - 1} onClick={() => setSlide(slide + 1)}><ChevronRight className="h-3.5 w-3.5" /></button>
        </div>
      )}
      {post.format === "video" && !video && (
        <button type="button" className="btn btn-secondary btn-sm mt-2 w-full" disabled={state === "making"} onClick={() => void play()}>
          <Play className="h-3.5 w-3.5" />{state === "making" ? "Making the video…" : "Watch the video"}
        </button>
      )}
      {problem && <p role="alert" className="mt-1 text-[12px] text-ink-rose">{problem}</p>}
    </div>
  );
}
