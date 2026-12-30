"use client";

import { useState } from "react";
import { Check, Mail, Pencil } from "lucide-react";
import { inputClass } from "@/components/ui/FormField";
import type { OutreachEmail } from "@/lib/marketing/types";

interface Props {
  email: OutreachEmail;
  busy: boolean;
  onAct: (body: object) => Promise<boolean>;
}

export default function OutreachCard({ email, busy, onAct }: Props) {
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(email.subject);
  const [body, setBody] = useState(email.body);
  const isDraft = email.status === "draft";
  // CRLF is what mail apps expect in a mailto body.
  const mailto = `mailto:${encodeURIComponent(email.email)}?subject=${encodeURIComponent(email.subject)}&body=${encodeURIComponent(email.body.replace(/\r?\n/g, "\r\n"))}`;

  return (
    <article className="card p-4" aria-label={`Email to ${email.company}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[13px]">
        <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${isDraft ? "bg-tint-amber text-ink-amber" : "bg-tint-green text-ink-green"}`}>
          {isDraft ? (email.step === 1 ? "First email" : `Follow-up ${email.step - 1}`) : "Sent"}
        </span>
        <span className="font-semibold text-fg">{email.company}</span>
        <span className="text-fg-muted">{email.email}</span>
      </div>
      {editing ? (
        <div className="space-y-2">
          <input aria-label="Subject" className={inputClass} value={subject} onChange={(e) => setSubject(e.target.value)} />
          <textarea aria-label="Message" className={`${inputClass} min-h-[220px] resize-y`} value={body} onChange={(e) => setBody(e.target.value)} />
        </div>
      ) : (
        <>
          <p className="text-sm font-medium text-fg">{email.subject}</p>
          {isDraft && <p className="mt-2 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-fg">{email.body}</p>}
          {isDraft && email.why && <p className="mt-3 text-[12.5px] text-fg-subtle">Why them: {email.why}</p>}
        </>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={async () => { if (await onAct({ action: "save", subject, body })) setEditing(false); }}>Save</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setEditing(false); setSubject(email.subject); setBody(email.body); }}>Cancel</button>
          </>
        ) : isDraft ? (
          <>
            <a className="btn btn-primary btn-sm" href={mailto}><Mail className="h-3.5 w-3.5" />Open in my email</a>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void onAct({ action: "sent" })}><Check className="h-3.5 w-3.5" />I sent it</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />Edit</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void onAct({ action: "discard" })}>Discard</button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void onAct({ action: "replied" })}>They replied</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void onAct({ action: "opted_out" })}>They said no thanks</button>
          </>
        )}
      </div>
    </article>
  );
}
