"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/lib/toast";
import { getErrorMessage } from "@/lib/utils";
import {
  Send, Wand2, Trash2, Inbox, AlertCircle, CornerDownLeft, BookOpen, Clock,
} from "lucide-react";

/**
 * Replies the agent drafted, waiting on a person.
 *
 * The reply is shown whole, not summarised, because the decision being asked
 * for is "would I send this" - and nobody can answer that from a preview.
 * What it was based on is shown underneath it for the same reason: a drafted
 * answer is only trustworthy if the facts behind it are checkable without
 * leaving the page.
 */

export interface SupportDraft {
  id: string;
  mailbox: string;
  subject: string;
  asked: string;
  reply: string;
  status: "drafted" | "holding" | "skipped" | "failed" | "sent" | "discarded";
  customer_id: string | null;
  grounds: { says: string; from: string }[];
  created_at: string;
}

const STATUS: Record<SupportDraft["status"], { label: string; cls: string }> = {
  drafted: { label: "Answered from the ERP", cls: "bg-[#f0fdf4] text-[#15803d]" },
  holding: { label: "Acknowledgement only", cls: "bg-[#fffbeb] text-[#92400e]" },
  sent: { label: "Sent", cls: "bg-[#eff6ff] text-[#1d4ed8]" },
  skipped: { label: "Nothing to answer", cls: "bg-[#f0f0f0] text-[#555]" },
  discarded: { label: "Discarded", cls: "bg-[#f0f0f0] text-[#555]" },
  failed: { label: "Could not write the draft", cls: "bg-[#fef2f2] text-[#b91c1c]" },
};

function when(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  });
}

export default function SupportDrafts({
  onCountChange,
}: {
  onCountChange?: (n: number) => void;
}) {
  const toast = useToast();
  const [drafts, setDrafts] = useState<SupportDraft[]>([]);
  const [status, setStatus] = useState<"waiting" | "sent" | "all">("waiting");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revising, setRevising] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/support-drafts?status=${status}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not load drafts");
      setDrafts(json.drafts ?? []);
      setLoadError(null);
      if (status === "waiting") onCountChange?.((json.drafts ?? []).length);
    } catch (err) {
      setLoadError(getErrorMessage(err, "Could not load drafts"));
    } finally {
      setLoading(false);
    }
  }, [status, onCountChange]);

  useEffect(() => {
    let cancelled = false;
    // Same shape the Review page uses: queueMicrotask keeps the first
    // setState out of the effect body, which the React Compiler lint
    // treats as an error (set-state-in-effect).
    queueMicrotask(() => { if (!cancelled) void load(); });
    return () => { cancelled = true; };
  }, [load]);

  async function act(id: string, action: "send" | "revise" | "discard", text?: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/support-drafts/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, instruction: text }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "That did not work");

      if (action === "send") toast.success("Sent");
      else if (action === "discard") toast.success("Discarded");
      else {
        toast.success(json.note || "Rewritten");
        setRevising(null);
        setInstruction("");
      }
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err, "That did not work"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <div className="mb-4 flex items-center gap-1">
        {(["waiting", "sent", "all"] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => { setStatus(s); setLoading(true); }}
            aria-pressed={status === s}
            className={`flex h-8 items-center rounded-lg px-3 text-xs font-medium transition-colors ${status === s ? "bg-[#0a0a0a] text-white" : "border border-[#eaeaea] text-[#666] hover:bg-[#fafafa]"}`}
          >
            {s === "waiting" ? "Waiting on you" : s === "sent" ? "Sent" : "Everything"}
          </button>
        ))}
      </div>

      {loadError && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#fecaca] bg-[#fef2f2] px-3 py-2.5">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#b91c1c]" />
          <p className="text-sm text-[#b91c1c]">{loadError}</p>
        </div>
      )}

      {loading ? (
        <div className="space-y-2">
          {[0, 1].map((i) => (
            <div key={i} className="h-40 animate-pulse rounded-xl border border-[#eaeaea] bg-[#fafafa]" />
          ))}
        </div>
      ) : drafts.length === 0 ? (
        <div className="card py-16 text-center">
          <Inbox className="mx-auto mb-3 h-8 w-8 text-[#ccc]" />
          <p className="text-sm font-medium text-[#333]">
            {status === "waiting" ? "No replies waiting" : "Nothing here"}
          </p>
          <p className="mt-1 text-[12.5px] text-[#999]">
            {status === "waiting"
              ? "The nightly pass drafts a reply when a customer asks something it can answer."
              : "Try a different filter."}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {drafts.map((d) => {
            const meta = STATUS[d.status] ?? STATUS.skipped;
            const busy = busyId === d.id;
            const open = d.status === "drafted" || d.status === "holding";

            return (
              <div key={d.id} className="card p-4">
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${meta.cls}`}>{meta.label}</span>
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-[#999]">
                    {when(d.created_at)}
                  </span>
                </div>

                <p className="text-sm font-semibold text-[#0a0a0a]">{d.subject}</p>
                <p className="mt-0.5 text-[12.5px] text-[#666]">{d.asked}</p>

                {d.reply && (
                  <div className="mt-3 rounded-xl border border-[#eaeaea] bg-[#fafafa] p-3">
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#0a0a0a]">{d.reply}</p>
                  </div>
                )}

                {d.grounds.length > 0 && (
                  <div className="mt-3">
                    <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#999]">
                      <BookOpen className="h-3.5 w-3.5" /> Based on
                    </p>
                    <ul className="space-y-0.5">
                      {d.grounds.map((g, i) => (
                        <li key={i} className="text-[12.5px] text-[#666]">
                          {g.says} <span className="text-[#999]">[{g.from}]</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {d.status === "holding" && (
                  <p className="mt-3 flex items-start gap-1.5 text-[12.5px] text-[#92400e]">
                    <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    This one acknowledges without answering — the ERP did not hold the answer.
                  </p>
                )}

                {open && (
                  <>
                    {revising === d.id ? (
                      <div className="mt-3">
                        <textarea
                          className="min-h-[72px] w-full resize-y rounded-lg border border-[#eaeaea] bg-white px-2.5 py-1.5 text-sm text-[#0a0a0a] outline-none transition-colors focus:border-[#0070f3]"
                          placeholder="What should change? e.g. mention their Spectrum account number, keep it shorter, say we'll call instead"
                          value={instruction}
                          onChange={(e) => setInstruction(e.target.value)}
                          autoFocus
                        />
                        <div className="mt-2 flex items-center gap-2">
                          <button
                            type="button"
                            className="flex h-8 items-center gap-1.5 rounded-lg bg-[#0a0a0a] px-3 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                            disabled={busy || !instruction.trim()}
                            onClick={() => void act(d.id, "revise", instruction)}
                          >
                            <CornerDownLeft className="h-3.5 w-3.5" />
                            {busy ? "Rewriting…" : "Rewrite it"}
                          </button>
                          <button
                            type="button"
                            className="flex h-8 items-center gap-1.5 rounded-lg border border-[#eaeaea] px-2.5 text-xs font-medium text-[#666] transition-colors hover:bg-[#fafafa] disabled:opacity-50"
                            onClick={() => { setRevising(null); setInstruction(""); }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className="flex h-8 items-center gap-1.5 rounded-lg bg-[#0a0a0a] px-3 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                          disabled={busy}
                          onClick={() => void act(d.id, "send")}
                        >
                          <Send className="h-3.5 w-3.5" />
                          {busy ? "Sending…" : "Send it"}
                        </button>
                        <button
                          type="button"
                          className="flex h-8 items-center gap-1.5 rounded-lg border border-[#eaeaea] px-2.5 text-xs font-medium text-[#666] transition-colors hover:bg-[#fafafa] disabled:opacity-50"
                          disabled={busy}
                          onClick={() => { setRevising(d.id); setInstruction(""); }}
                        >
                          <Wand2 className="h-3.5 w-3.5" />
                          Ask for changes
                        </button>
                        <button
                          type="button"
                          className="flex h-8 items-center gap-1.5 rounded-lg border border-[#eaeaea] px-2.5 text-xs font-medium text-[#666] transition-colors hover:bg-[#fafafa] disabled:opacity-50"
                          disabled={busy}
                          onClick={() => void act(d.id, "discard")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Discard
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
