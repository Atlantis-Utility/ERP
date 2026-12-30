"use client";

import { useState } from "react";
import { Check, ExternalLink, Pencil, Wand2 } from "lucide-react";
import PostMedia from "./PostMedia";
import { inputClass } from "@/components/ui/FormField";
import { captionWarnings, MAX_SAY, platformLabel, type MarketingPost, type Platform, type PostStatus } from "@/lib/marketing/types";

const FORMAT = { image: "Graphic", carousel: "Carousel", video: "Video" };

const STATUS: Record<PostStatus, { label: string; cls: string }> = {
  draft:     { label: "Needs approval",  cls: "bg-tint-amber text-ink-amber" },
  approved:  { label: "Approved",        cls: "bg-tint-blue text-ink-blue" },
  sending:   { label: "Scheduling",      cls: "bg-tint-blue text-ink-blue" },
  scheduled: { label: "Scheduled",       cls: "bg-tint-green text-ink-green" },
  attention: { label: "Needs attention", cls: "bg-tint-rose text-ink-rose" },
  published: { label: "Published",       cls: "bg-tint-green text-ink-green" },
  skipped:   { label: "Skipped",         cls: "bg-tint-slate text-ink-slate" },
};

interface Props {
  post: MarketingPost;
  busy: boolean;
  bufferReady: boolean;
  aiReady: boolean;
  /** The narrator, or null while videos are silent. */
  voice: string | null;
  onAct: (body: object) => Promise<boolean>;
}

export default function PostCard({ post, busy, bufferReady, aiReady, voice, onAct }: Props) {
  const platforms = Object.keys(post.captions) as Platform[];
  const [platform, setPlatform] = useState<Platform>(platforms[0]);
  const [mode, setMode] = useState<"view" | "edit" | "rewrite">("view");
  const [draft, setDraft] = useState({ headline: "", subline: "", voiceover: "", slides: post.slides, captions: post.captions });
  const [instruction, setInstruction] = useState("");
  // Read once: whether the time has passed only has to be right when the page loads.
  const [loadedAt] = useState(() => Date.now());

  const current = platforms.includes(platform) ? platform : platforms[0];
  const missed = new Date(post.scheduled_at).getTime() < loadedAt;
  const status = STATUS[post.status];
  const warnings = [...new Set([post.headline, post.subline, post.voiceover ?? "", ...post.slides.flatMap((s) => [s.title, s.body, s.say ?? ""]), ...Object.values(post.captions)].flatMap(captionWarnings))];
  const editable = ["draft", "approved", "skipped"].includes(post.status);
  const when = new Date(post.scheduled_at).toLocaleString("en-US", {
    weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles",
  });

  function startEdit() {
    setDraft({ headline: post.headline, subline: post.subline, voiceover: post.voiceover ?? "", slides: post.slides.map((s) => ({ ...s })), captions: { ...post.captions } });
    setMode("edit");
  }

  return (
    <article className="card p-4" aria-label={`Post for ${when}`}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${status.cls}`}>{status.label}</span>
        <span className="text-[13px] font-medium text-fg">{when}</span>
        <span className="text-[13px] text-fg-subtle">{FORMAT[post.format]} · {post.theme}</span>
      </div>
      {post.angle && <p className="mb-3 text-[12.5px] leading-relaxed text-fg-muted">{post.angle}</p>}

      <div className="flex flex-col gap-4 sm:flex-row">
        <PostMedia key={JSON.stringify([post.headline, post.subline, post.voiceover, post.slides, voice])} post={post} />
        <div className="min-w-0 flex-1">
          {mode === "edit" && (
            <div className="mb-3 space-y-2">
              <input aria-label="Headline on the graphic" className={inputClass} maxLength={110} value={draft.headline} onChange={(e) => setDraft({ ...draft, headline: e.target.value })} />
              <input aria-label="Second line on the graphic" className={inputClass} maxLength={110} value={draft.subline} onChange={(e) => setDraft({ ...draft, subline: e.target.value })} />
              {post.format === "video" && (
                <textarea aria-label="Voice-over for the opening" placeholder="What the voice says over the opening" className={`${inputClass} resize-y`} rows={2} maxLength={MAX_SAY} value={draft.voiceover} onChange={(e) => setDraft({ ...draft, voiceover: e.target.value })} />
              )}
              {draft.slides.map((slide, i) => {
                const change = (part: Partial<typeof slide>) =>
                  setDraft({ ...draft, slides: draft.slides.map((s, n) => (n === i ? { ...s, ...part } : s)) });
                const name = `${post.format === "video" ? "Scene" : "Slide"} ${i + 2}`;
                return (
                  <div key={i} className="space-y-1 border-l-2 border-line pl-2">
                    <input aria-label={`${name} title`} placeholder={`${name} title`} className={inputClass} maxLength={80} value={slide.title} onChange={(e) => change({ title: e.target.value })} />
                    <input aria-label={`${name} text`} placeholder={`${name} text`} className={inputClass} maxLength={180} value={slide.body} onChange={(e) => change({ body: e.target.value })} />
                    {post.format === "video" && (
                      <textarea aria-label={`${name} voice-over`} placeholder="What the voice says here" className={`${inputClass} resize-y`} rows={2} maxLength={MAX_SAY} value={slide.say ?? ""} onChange={(e) => change({ say: e.target.value })} />
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="mb-2 flex flex-wrap gap-1">
            {platforms.map((p) => (
              <button
                key={p} type="button" aria-pressed={p === current} onClick={() => setPlatform(p)}
                className={`rounded-md px-2 py-1 text-[12px] font-medium ${p === current ? "bg-brand-tint text-brand-strong" : "text-fg-muted hover:bg-fill"}`}
              >
                {platformLabel(p)}
              </button>
            ))}
          </div>
          {mode === "edit" ? (
            <textarea
              aria-label={`${platformLabel(current)} caption`} className={`${inputClass} min-h-[140px] resize-y`}
              value={draft.captions[current] ?? ""}
              onChange={(e) => setDraft({ ...draft, captions: { ...draft.captions, [current]: e.target.value } })}
            />
          ) : (
            <p className="whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-fg">{post.captions[current]}</p>
          )}
          {mode === "view" && post.format === "video" && post.voiceover && (
            <details className="mt-3 text-[13px] text-fg-muted">
              <summary className="cursor-pointer font-medium text-fg">What the voice says</summary>
              <p className="mt-1 leading-relaxed">{[post.voiceover, ...post.slides.map((s) => s.say)].filter(Boolean).join(" ")}</p>
            </details>
          )}
        </div>
      </div>

      {warnings.length > 0 && editable && (
        <p className="mt-3 text-[12.5px] text-ink-amber">Check before approving: this {warnings.join(", ")}.</p>
      )}
      {post.deliveries.some((d) => d.error || d.link) && (
        <ul className="mt-3 space-y-1 text-[12.5px]">
          {post.deliveries.filter((d) => d.error || d.link).map((d) => (
            <li key={d.platform} className={d.error ? "text-ink-rose" : "text-fg-muted"}>
              {platformLabel(d.platform)}:{" "}
              {d.error ?? <a className="inline-flex items-center gap-1 underline" href={d.link} target="_blank" rel="noreferrer">view post <ExternalLink className="h-3 w-3" /></a>}
            </li>
          ))}
        </ul>
      )}

      {mode === "rewrite" && (
        <textarea
          aria-label="What should change" className={`${inputClass} mt-3 min-h-[64px] resize-y`} value={instruction} autoFocus
          placeholder="What should change? e.g. shorter, funnier, aim it at restaurants"
          onChange={(e) => setInstruction(e.target.value)}
        />
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {mode === "edit" ? (
          <>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={async () => { if (await onAct({ action: "save", ...draft })) setMode("view"); }}>Save</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMode("view")}>Cancel</button>
          </>
        ) : mode === "rewrite" ? (
          <>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || !instruction.trim()} onClick={async () => { if (await onAct({ action: "rewrite", instruction })) { setMode("view"); setInstruction(""); } }}>{busy ? "Rewriting…" : "Rewrite it"}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMode("view")}>Cancel</button>
          </>
        ) : (
          <>
            {editable && (missed || post.status === "skipped") ? (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void onAct({ action: "move" })}>Move to the next open day</button>
            ) : post.status === "draft" ? (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void onAct({ action: "approve" })}><Check className="h-3.5 w-3.5" />Approve</button>
            ) : post.status === "approved" && bufferReady ? (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void onAct({ action: "publish" })}>Schedule now</button>
            ) : post.status === "attention" && !missed ? (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void onAct({ action: "publish" })}>Try the failed ones again</button>
            ) : null}
            {editable && (
              <>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={startEdit}><Pencil className="h-3.5 w-3.5" />Edit</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !aiReady} onClick={() => setMode("rewrite")}><Wand2 className="h-3.5 w-3.5" />Ask for changes</button>
              </>
            )}
            {(post.status === "draft" || post.status === "approved") && (
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void onAct({ action: "skip" })}>Skip this day</button>
            )}
            {(post.status === "scheduled" || post.status === "attention") && !missed && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void onAct({ action: "unschedule" })}>Take off the schedule</button>
            )}
          </>
        )}
      </div>
    </article>
  );
}
