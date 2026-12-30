"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, RefreshCw, Sparkles } from "lucide-react";
import Header from "@/components/layout/Header";
import Select from "@/components/ui/Select";
import PostCard from "@/components/marketing/PostCard";
import VoicePicker from "@/components/marketing/VoicePicker";
import OutreachCard from "@/components/marketing/OutreachCard";
import { useToast } from "@/lib/toast";
import { getErrorMessage } from "@/lib/utils";
import {
  PLATFORMS,
  type BufferChannel, type MarketingPost, type MarketingReport, type OutreachEmail, type Platform, type Voice,
} from "@/lib/marketing/types";

interface Data {
  posts: MarketingPost[];
  outreach: OutreachEmail[];
  channels: BufferChannel[];
  chosen: Partial<Record<Platform, string>>;
  report: MarketingReport;
  bufferReady: boolean;
  bufferError: string | null;
  aiReady: boolean;
  voiceReady: boolean;
  voiceError: string | null;
  voices: Voice[];
  voice: string | null;
  research: { text: string; sources: { title: string; url: string }[]; at: string; costUsd: number } | null;
}

type Tab = "posts" | "outreach" | "report" | "research";
const TABS: { key: Tab; label: string }[] = [
  { key: "posts", label: "Social posts" },
  { key: "outreach", label: "Lead emails" },
  { key: "report", label: "This week" },
  { key: "research", label: "What's working" },
];

async function call(url: string, body?: object) {
  const res = await fetch(url, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "That didn't work");
  return json;
}

export default function MarketingPage() {
  const toast = useToast();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("posts");
  const [busy, setBusy] = useState<string | null>(null);
  const [showPast, setShowPast] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await call("/api/marketing"));
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err, "Could not load marketing"));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void load(); });
    return () => { cancelled = true; };
  }, [load]);

  /** Runs one action, says how it went, and reloads. True when it worked. */
  const act = useCallback(async (key: string, url: string, body: object): Promise<boolean> => {
    setBusy(key);
    let ok = true;
    try {
      toast.success((await call(url, body)).note ?? "Done");
    } catch (err) {
      ok = false;
      toast.error(getErrorMessage(err, "That didn't work"));
    }
    await load();
    setBusy(null);
    return ok;
  }, [load, toast]);

  if (!data) {
    return (
      <div>
        <Header title="Marketing" subtitle="Social posts and lead emails, drafted by AI and approved by you" />
        {error ? <Notice text={error} /> : <div className="h-48 animate-pulse rounded-2xl border border-line bg-surface-2" />}
      </div>
    );
  }

  const waiting = data.posts.filter((p) => p.status === "draft" || p.status === "attention").length;
  const shown = data.posts.filter((p) => showPast || !["published", "skipped"].includes(p.status));
  const hidden = data.posts.length - data.posts.filter((p) => !["published", "skipped"].includes(p.status)).length;
  const drafts = data.outreach.filter((o) => o.status === "draft");
  const sent = data.outreach.filter((o) => o.status === "sent");

  return (
    <div>
      <Header
        title="Marketing"
        subtitle={waiting ? `${waiting} post${waiting === 1 ? "" : "s"} waiting on you` : "Social posts and lead emails, drafted by AI and approved by you"}
      />
      {error && <Notice text={error} />}

      <div className="mb-5 flex flex-wrap items-center gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.key} type="button" aria-pressed={tab === t.key} onClick={() => setTab(t.key)}
            className={`btn btn-sm ${tab === t.key ? "btn-primary" : "btn-secondary"}`}
          >
            {t.label}{t.key === "outreach" && drafts.length > 0 ? ` (${drafts.length})` : ""}
          </button>
        ))}
      </div>

      {tab === "posts" && (
        <>
          <Accounts data={data} onChoose={(service, channelId) => void act("channel", "/api/marketing", { action: "channel", service, channelId })} />
          {data.voiceError ? <Notice text={data.voiceError} /> : (
            <VoicePicker
              ready={data.voiceReady} voices={data.voices} chosen={data.voice} busy={!!busy}
              onChoose={(voiceId) => void act("voice", "/api/marketing", { action: "voice", voiceId })}
            />
          )}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {data.posts.length === 0 ? (
              <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => void act("start", "/api/marketing", { action: "start" })}>
                {busy === "start" ? "Adding…" : "Add the first week"}
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || !data.aiReady} onClick={() => void act("draft", "/api/marketing", { action: "draft" })}>
                <Sparkles className="h-3.5 w-3.5" />{busy === "draft" ? "Writing…" : "Fill the week ahead"}
              </button>
            )}
            <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void act("sync", "/api/marketing", { action: "sync" })}>
              <RefreshCw className="h-3.5 w-3.5" />Check what went out
            </button>
            {hidden > 0 && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowPast((v) => !v)}>
                {showPast ? "Hide" : "Show"} {hidden} published or skipped
              </button>
            )}
          </div>
          {shown.length === 0 ? (
            <Empty title="Nothing on the calendar" text={data.posts.length ? "Fill the week ahead to draft new posts." : "Add a first week of graphics, carousels and videos. Nothing goes out until you approve it."} />
          ) : (
            <div className="grid gap-4 xl:grid-cols-2">
              {shown.map((p) => (
                <PostCard
                  key={p.id} post={p} busy={!!busy} bufferReady={data.bufferReady} aiReady={data.aiReady} voice={data.voice}
                  onAct={(body) => act(p.id, `/api/marketing/posts/${p.id}`, body)}
                />
              ))}
            </div>
          )}
        </>
      )}

      {tab === "outreach" && (
        <>
          <p className="mb-4 max-w-2xl text-[13px] text-fg-muted">
            Nothing here sends by itself. Open an email in your mail app, send it, then mark it sent.
            Follow-ups are drafted 4 and 7 days later unless you record a reply.
          </p>
          <button type="button" className="btn btn-primary btn-sm mb-4" disabled={!!busy || !data.aiReady} onClick={() => void act("outreach", "/api/marketing", { action: "outreach" })}>
            <Sparkles className="h-3.5 w-3.5" />{busy === "outreach" ? "Writing…" : "Draft up to 5 emails"}
          </button>
          {drafts.length + sent.length === 0 && <Empty title="No emails yet" text="Drafts are written for new leads that have an email address." />}
          <div className="space-y-3">
            {[...drafts, ...sent].map((o) => (
              <OutreachCard
                key={o.id} email={o} busy={!!busy}
                onAct={(body) => act(o.id, `/api/marketing/outreach/${o.id}`, body)}
              />
            ))}
          </div>
        </>
      )}

      {tab === "report" && (
        <>
          <p className="mb-4 text-[13px] text-fg-muted">The last seven days.</p>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {([
              ["Posts published", data.report.published],
              ["Posts needing attention now", data.report.needAttention],
              ["New leads found", data.report.leadsFound],
              ["Lead emails sent", data.report.emailsSent],
              ["Replies", data.report.replies],
              ["Leads now at appointment", data.report.appointments],
            ] as const).map(([label, n]) => (
              <div key={label} className="card p-4">
                <p className="text-2xl font-bold tabular-nums text-fg">{n.toLocaleString()}</p>
                <p className="mt-1 text-[13px] text-fg-muted">{label}</p>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === "research" && (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-fg-muted">
              {data.research
                ? `Read from the live web on ${new Date(data.research.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}. It shapes how the posts are written - the opening, the shape, the pacing - and never what they claim.`
                : "Nothing researched yet. The daily run does this once a week, or you can start it now."}
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!!busy || !data.aiReady}
              onClick={() => void act("research", "/api/marketing", { action: "research" })}
            >
              {busy === "research" ? "Reading…" : data.research ? "Read again" : "Research now"}
            </button>
          </div>

          {data.research && (
            <>
              <div className="card p-4 sm:p-5">
                {/* Prose with the model's own paragraph breaks and ** emphasis
                    kept legible, rather than a markdown renderer for one page. */}
                {data.research.text.split(/\n{2,}/).map((para, i) => (
                  <p key={i} className="mb-3 text-[13px] leading-relaxed text-fg last:mb-0">
                    {para.split(/\*\*(.+?)\*\*/g).map((bit, j) =>
                      j % 2 === 1 ? <strong key={j} className="font-semibold">{bit}</strong> : bit,
                    )}
                  </p>
                ))}
              </div>

              <p className="mt-4 mb-2 text-[13px] font-semibold text-fg">
                Where it looked
                <span className="ml-2 font-normal text-fg-subtle">
                  {data.research.sources.length} sources · ${data.research.costUsd.toFixed(2)}
                </span>
              </p>
              {data.research.sources.length === 0 ? (
                <p className="text-[13px] text-fg-muted">
                  It recorded no sources for this one, so take the brief as direction rather than evidence.
                </p>
              ) : (
                <ul className="space-y-1">
                  {data.research.sources.map((src) => (
                    <li key={src.url}>
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="text-[13px] text-brand-strong hover:underline"
                      >
                        {src.title}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function Notice({ text }: { text: string }) {
  return (
    <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl bg-tint-rose px-3 py-2.5 text-[13px] text-ink-rose">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{text}
    </div>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="card px-4 py-14 text-center">
      <p className="text-sm font-medium text-fg">{title}</p>
      <p className="mt-1 text-[13px] text-fg-muted">{text}</p>
    </div>
  );
}

function Accounts({ data, onChoose }: { data: Data; onChoose: (service: Platform, id: string) => void }) {
  if (!data.bufferReady) {
    return <Notice text="Buffer isn't connected, so nothing will be published yet. Add BUFFER_API_KEY to the site's settings. You can still review and approve." />;
  }
  if (data.bufferError) return <Notice text={data.bufferError} />;
  return (
    <div className="card mb-4 grid gap-x-6 gap-y-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
      {PLATFORMS.map((p) => {
        const mine = data.channels.filter((c) => c.service === p.key);
        return (
          <div key={p.key} className="min-w-0 text-[13px]">
            <p className="font-medium text-fg">{p.label}</p>
            {mine.length > 1 ? (
              <Select
                className="mt-1" value={data.chosen[p.key] ?? ""} placeholder="Choose an account"
                options={mine.map((c) => ({ value: c.id, label: c.name }))} onChange={(id) => onChoose(p.key, id)}
              />
            ) : (
              <p className={`truncate ${mine.length ? "text-ink-green" : "text-fg-subtle"}`}>{mine[0]?.name ?? "Not connected in Buffer"}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}
