"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle, ArrowRight, Ban, Check, Clock, FileText, KeyRound, Send, ShieldCheck,
} from "lucide-react";

import { useToast } from "@/lib/toast";
import { getErrorMessage } from "@/lib/utils";
import type { PortOutCard, PortOutState } from "@/lib/db/port-out";

/**
 * The port-out queue.
 *
 * A customer asking to leave, from their email to the record that goes with
 * their numbers. Two things on this page are irreversible and both ask
 * separately: the cancellation form going to the customer, and - days later,
 * after the carrier has answered - the record, which carries the PIN that
 * moves the numbers.
 *
 * The PIN itself is never fetched to the browser. A card says we have one;
 * it does not say what it is, because nothing on this page needs to read the
 * credential to decide whether to send it.
 */

const STATE_LABEL: Record<PortOutState, string> = {
  awaiting_form_approval: "Needs your approval",
  form_sent: "Form sent",
  awaiting_lnp: "Waiting on RingLogix",
  pin_received: "PIN received",
  awaiting_csr_approval: "Record ready to send",
  csr_sent: "Record sent",
  closed: "Done",
  declined: "Declined",
};

const STATE_TONE: Record<PortOutState, string> = {
  awaiting_form_approval: "bg-tint-orange text-ink-orange",
  form_sent: "bg-tint-blue text-ink-blue",
  awaiting_lnp: "bg-tint-blue text-ink-blue",
  pin_received: "bg-tint-orange text-ink-orange",
  awaiting_csr_approval: "bg-tint-orange text-ink-orange",
  csr_sent: "bg-tint-green text-ink-green",
  closed: "bg-tint-green text-ink-green",
  declined: "bg-canvas text-fg-muted",
};

const DONE: PortOutState[] = ["csr_sent", "closed", "declined"];

function when(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export default function PortOutQueue() {
  const { success, error: toastError } = useToast();
  const [rows, setRows] = useState<PortOutCard[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [recipient, setRecipient] = useState<Record<string, string>>({});
  const [pinEntry, setPinEntry] = useState<Record<string, { pin: string; dids: string }>>({});
  const [showDone, setShowDone] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/port-out", { cache: "no-store" });
      // A 403 here is an ordinary non-admin: the queue simply is not theirs,
      // and an error banner would be wrong rather than informative.
      if (res.status === 403 || res.status === 401) {
        setRows([]);
        setLoaded(true);
        return;
      }
      const body = (await res.json()) as { requests?: PortOutCard[] };
      setRows(body.requests ?? []);
    } catch {
      /* the page has its own banner for a dead network */
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // queueMicrotask keeps the first setState out of the effect body, which
    // the React Compiler lint treats as an error (set-state-in-effect). Same
    // shape as the page this sits on.
    queueMicrotask(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const open = useMemo(() => rows.filter((r) => !DONE.includes(r.state)), [rows]);
  const done = useMemo(() => rows.filter((r) => DONE.includes(r.state)), [rows]);

  async function act(row: PortOutCard, action: string, extra: Record<string, unknown> = {}) {
    setBusy(row.id);
    try {
      const res = await fetch(`/api/port-out/${row.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const body = (await res.json()) as { error?: string; sentTo?: string; sentFrom?: string };
      if (!res.ok) throw new Error(body.error ?? "That did not work");

      if (action === "approve-form") success(`Cancellation form sent to ${body.sentTo}`);
      else if (action === "request-pin") success(`PIN requested from RingLogix, sent from ${body.sentFrom}`);
      else if (action === "approve-csr") success(`Record sent to ${body.sentTo}`);
      else if (action === "decline") success("Closed without sending anything");
      else if (action === "close") success("Marked done");
      else success("Saved");

      await load();
    } catch (err) {
      toastError(getErrorMessage(err, "That did not work"));
    } finally {
      setBusy(null);
    }
  }

  if (!loaded || rows.length === 0) return null;

  const card = (r: PortOutCard) => {
    const working = busy === r.id;
    const to = recipient[r.id] ?? r.recipientEmail ?? r.requesterEmail;
    const entry = pinEntry[r.id] ?? { pin: "", dids: "" };

    return (
      <div key={r.id} className="card p-3 sm:p-4">
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
          <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${STATE_TONE[r.state]}`}>
            {STATE_LABEL[r.state]}
          </span>
          <span className="rounded-md bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-fg-muted">
            {r.kind === "port_out" ? "Port-out" : "Cancellation"}
          </span>
          {!r.customerId && (
            <span className="rounded-md bg-tint-amber px-1.5 py-0.5 text-[11px] font-medium text-ink-amber">
              Not matched to a customer
            </span>
          )}
          {r.hasPin && (
            <span className="inline-flex items-center gap-1 rounded-md bg-tint-green px-1.5 py-0.5 text-[11px] font-medium text-ink-green">
              <KeyRound className="h-3 w-3" />
              PIN held{r.didCount ? ` · ${r.didCount} number${r.didCount === 1 ? "" : "s"}` : ""}
            </span>
          )}
        </div>

        <p className="text-sm font-semibold text-fg">{r.customerName ?? r.requesterEmail}</p>
        <p className="mt-1 text-sm text-fg-muted">{r.asked}</p>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-fg-muted">
          <span>{r.requesterName ? `${r.requesterName} <${r.requesterEmail}>` : r.requesterEmail}</span>
          <span>to {r.mailbox}</span>
          <span>{when(r.createdAt)}</span>
          {r.formSentAt && <span>form sent {when(r.formSentAt)}</span>}
          {r.lnpSentAt && <span>asked RingLogix {when(r.lnpSentAt)}</span>}
        </div>

        {r.notes && (
          <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-canvas px-2.5 py-2 text-[12.5px] text-fg-muted">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {r.notes}
          </p>
        )}

        {/* ── what you can do, which depends only on where it has got to ── */}

        {r.state === "awaiting_form_approval" && (
          <div className="mt-3 space-y-2">
            <label className="field-label" htmlFor={`to-${r.id}`}>
              Send the cancellation form to
            </label>
            <input
              id={`to-${r.id}`}
              className="input"
              value={to}
              onChange={(e) => setRecipient((p) => ({ ...p, [r.id]: e.target.value }))}
              placeholder="name@company.com"
            />
            <p className="text-[12.5px] text-fg-subtle">
              Pre-filled with whoever wrote in. Change it if they are not the authorized contact.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className="btn btn-primary btn-sm"
                disabled={working}
                onClick={() => void act(r, "approve-form", { recipientEmail: to, recipientName: r.requesterName })}
              >
                <Send />
                Send the form
              </button>
              <button
                className="btn btn-plain btn-sm"
                disabled={working}
                onClick={() => void act(r, "decline", { reason: "Declined on the Review page" })}
              >
                <Ban />
                Not a real request
              </button>
            </div>
          </div>
        )}

        {r.state === "form_sent" && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {r.kind === "port_out" ? (
              <>
                <button
                  className="btn btn-primary btn-sm"
                  disabled={working}
                  onClick={() => void act(r, "request-pin")}
                >
                  <ArrowRight />
                  Signed form is back — ask RingLogix for the PIN
                </button>
                <span className="text-[12.5px] text-fg-subtle">Sent from your own mailbox, over your name.</span>
              </>
            ) : (
              <>
                <button className="btn btn-secondary btn-sm" disabled={working} onClick={() => void act(r, "close")}>
                  <Check />
                  Signed form is back — mark done
                </button>
                <span className="text-[12.5px] text-fg-subtle">
                  Nothing is porting, so stopping the service and the billing is still a person&apos;s job in the portal.
                </span>
              </>
            )}
          </div>
        )}

        {r.state === "awaiting_lnp" && (
          <div className="mt-3 space-y-2">
            <p className="flex items-center gap-1.5 text-[12.5px] text-fg-muted">
              <Clock className="h-3.5 w-3.5" />
              Their reply is read automatically when it lands in {r.lnpMailbox ?? "your mailbox"}. Enter it by hand if
              it went somewhere else.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                className="input w-40"
                value={entry.pin}
                onChange={(e) => setPinEntry((p) => ({ ...p, [r.id]: { ...entry, pin: e.target.value } }))}
                placeholder="Port-out PIN"
              />
              <input
                className="input flex-1"
                value={entry.dids}
                onChange={(e) => setPinEntry((p) => ({ ...p, [r.id]: { ...entry, dids: e.target.value } }))}
                placeholder="Numbers, comma separated"
              />
              <button
                className="btn btn-secondary btn-sm"
                disabled={working || !entry.pin.trim()}
                onClick={() =>
                  void act(r, "set-pin", {
                    pin: entry.pin,
                    dids: entry.dids.split(",").map((d) => d.trim()).filter(Boolean),
                  })
                }
              >
                Save
              </button>
            </div>
          </div>
        )}

        {(r.state === "pin_received" || r.state === "awaiting_csr_approval") && (
          <div className="mt-3 space-y-2">
            <p className="flex items-start gap-1.5 rounded-lg bg-tint-orange px-2.5 py-2 text-[12.5px] text-ink-orange">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              The record carries the PIN, which is what another carrier accepts as permission to take these numbers. It
              goes to {to} and cannot be recalled.
            </p>
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-primary btn-sm" disabled={working} onClick={() => void act(r, "approve-csr")}>
                <FileText />
                Send the record
              </button>
              <button
                className="btn btn-plain btn-sm"
                disabled={working}
                onClick={() => void act(r, "decline", { reason: "Record withheld on the Review page" })}
              >
                <Ban />
                Hold it
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="mb-6">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="section-title">
          Leaving us
          {open.length > 0 && <span className="ml-2 text-fg-subtle">{open.length}</span>}
        </h2>
        {done.length > 0 && (
          <button className="btn btn-plain btn-sm" onClick={() => setShowDone((v) => !v)}>
            {showDone ? "Hide" : `Show ${done.length} finished`}
          </button>
        )}
      </div>

      {open.length === 0 ? (
        <p className="card px-3 py-4 text-[12.5px] text-fg-muted">Nothing waiting. Finished requests are below.</p>
      ) : (
        <div className="space-y-2">{open.map(card)}</div>
      )}

      {showDone && <div className="mt-2 space-y-2 opacity-75">{done.map(card)}</div>}
    </section>
  );
}
