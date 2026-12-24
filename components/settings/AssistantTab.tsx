"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";

/**
 * The assistant's on/off. The value lives in the portal (the assistant runs
 * there), and this reads and changes that same value, so the portal's
 * Settings and this one always agree.
 */
export default function AssistantTab({ onSave }: { onSave: (msg: string) => void }) {
  const [state, setState] = useState<{ on: boolean; available: boolean; missing: boolean } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/assistant/setting")
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!live) return;
        if (r.ok) setState(d);
        else setError(d.error || "Couldn't read the setting.");
      })
      .catch(() => live && setError("Couldn't reach the portal."));
    return () => { live = false; };
  }, []);

  async function change(on: boolean) {
    setSaving(true);
    try {
      const res = await fetch("/api/assistant/setting", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't save that.");
      setState((x) => (x ? { ...x, on } : x));
      window.dispatchEvent(new Event("assistant-setting"));
      onSave(on ? "The assistant is on, here and in the portal" : "The assistant is off, here and in the portal");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that.");
    } finally {
      setSaving(false);
    }
  }

  const on = Boolean(state?.on);
  const disabled = !state || !state.available || state.missing || saving;
  const hint = error
    ? error
    : !state
      ? "Checking…"
      : !state.available
        ? "AI features aren't set up in the portal yet, so the assistant can't be turned on."
        : state.missing
          ? "The portal's database needs supabase/migration-ai-assistant.sql first."
          : "Ask questions and get things done by typing or speaking, from the Ask button in the top bar. Anything that changes something waits for you to press Do it. This is the same switch as in the portal's Settings: turning it on or off here changes both.";

  return (
    <div className="card p-6">
      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <span className="grid place-items-center w-10 h-10 rounded-full bg-brand-tint text-brand-strong shrink-0"><Sparkles className="w-5 h-5" /></span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-fg">AI assistant</p>
          <p className={`text-[13px] mt-0.5 ${error ? "text-ink-rose" : "text-fg-muted"}`}>{hint}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="AI assistant"
          disabled={disabled}
          onClick={() => change(!on)}
          className={`shrink-0 w-[46px] h-7 rounded-full flex items-center p-0.5 transition-colors duration-200 disabled:opacity-50 ${on ? "bg-switch-on" : "bg-fill-strong"}`}
        >
          <span className={`w-6 h-6 rounded-full bg-white shadow-sm transition-transform duration-200 ${on ? "translate-x-[18px]" : ""}`} />
        </button>
      </div>
    </div>
  );
}
