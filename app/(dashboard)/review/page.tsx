"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Header from "@/components/layout/Header";
import LiveIndicator from "@/components/ui/LiveIndicator";
import Select from "@/components/ui/Select";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { useToast } from "@/lib/toast";
import { getErrorMessage } from "@/lib/utils";
import type { ReviewItem, ReviewStatus } from "@/lib/db/email-intel";
import SupportDrafts from "@/components/review/SupportDrafts";
import {
  Check, X, Mail, Building2, Phone, BriefcaseBusiness, Inbox, AlertCircle, Pencil,
} from "lucide-react";

/**
 * What the mailbox analysis could not decide on its own.
 *
 * The counterweight to the one branch of the nightly run that writes into
 * shared customer records. Anything the model was not confident about, or
 * could not place against a customer, stops here instead - so the cost of
 * being unsure is a card somebody skims, not a wrong contact on an account.
 *
 * Deliberately not a list of emails. Every row is a proposed change to the
 * ERP with the evidence attached, because the question being asked is "do I
 * want this record", not "did I read this message".
 */

interface CustomerOption {
  id: string;
  company: string;
}

const KIND_LABEL: Record<ReviewItem["kind"], string> = {
  contact_add: "New contact",
  contact_update: "Changed detail",
  customer_unknown: "Unplaced sender",
};

function formatWhen(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  });
}

export default function ReviewPage() {
  const { success, error: toastError } = useToast();

  const [items, setItems] = useState<ReviewItem[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [status, setStatus] = useState<ReviewStatus | "all">("pending");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  /** Per-row overrides, so a reviewer can fix a name before approving it. */
  const [edits, setEdits] = useState<Record<string, Partial<ReviewItem["proposed"]>>>({});
  const [chosenCustomer, setChosenCustomer] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [view, setView] = useState<"suggestions" | "drafts">("suggestions");
  const [draftCount, setDraftCount] = useState(0);

  const load = useCallback(
    async (fresh = false) => {
      try {
        const res = await fetch(`/api/email-review?status=${status}`, {
          cache: fresh ? "no-store" : "default",
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Review queue unavailable (${res.status})`);
        }
        const body = (await res.json()) as { items: ReviewItem[] };
        setItems(body.items);
        setLoadError(null);
      } catch (err) {
        setLoadError(getErrorMessage(err, "Could not load the review queue"));
      } finally {
        setLoading(false);
      }
    },
    [status],
  );

  const liveState = useLiveRefresh({
    intervalMs: 5 * 60_000,
    onRefresh: async () => { await load(true); },
  });

  useEffect(() => {
    let cancelled = false;
    // queueMicrotask keeps the first setState out of the effect body, which
    // the React Compiler lint treats as an error (set-state-in-effect).
    queueMicrotask(() => { if (!cancelled) void load(); });
    return () => { cancelled = true; };
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void (async () => {
        try {
          const res = await fetch("/api/ringlogix/customers");
          if (!res.ok) return;
          const body = (await res.json()) as { customers?: CustomerOption[] };
          if (!cancelled) {
            setCustomers(
              (body.customers ?? [])
                .filter((c) => c.id && c.company)
                .sort((a, b) => a.company.localeCompare(b.company)),
            );
          }
        } catch {
          // The picker degrades to "no options"; approving a placed contact
          // still works, which is the common case.
        }
      })();
    });
    return () => { cancelled = true; };
  }, []);

  const pendingCount = useMemo(() => items.filter((i) => i.status === "pending").length, [items]);

  async function resolve(item: ReviewItem, next: "approved" | "rejected") {
    const customerId = item.customerId ?? chosenCustomer[item.id] ?? "";
    if (next === "approved" && !customerId) {
      toastError("Pick a customer for this sender first");
      return;
    }

    setBusyId(item.id);
    try {
      const res = await fetch(`/api/email-review/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: next,
          customerId: customerId || undefined,
          customerName: customers.find((c) => c.id === customerId)?.company,
          proposed: edits[item.id],
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; note?: string };
      if (!res.ok) throw new Error(body.error ?? `Could not save (${res.status})`);

      if (next === "approved") {
        success(body.note ?? `Added to ${customers.find((c) => c.id === customerId)?.company ?? "the customer"}`);
      } else {
        success("Dismissed — we won't ask about this sender again");
      }
      setItems((prev) => prev.filter((i) => i.id !== item.id));
    } catch (err) {
      toastError(getErrorMessage(err, "Could not save that decision"));
    } finally {
      setBusyId(null);
    }
  }

  function setEdit(id: string, field: keyof ReviewItem["proposed"], value: string) {
    setEdits((prev) => ({ ...prev, [id]: { ...prev[id], [field]: value } }));
  }

  return (
    <div>
      <Header
        title="Review"
        subtitle={
          pendingCount + draftCount > 0
            ? `${pendingCount + draftCount} thing${pendingCount + draftCount === 1 ? "" : "s"} from your mailbox waiting on you`
            : "What the nightly mailbox pass needs a human decision on"
        }
        actions={
          <div className="flex items-center gap-2">
            <div className={`w-36 ${view === "suggestions" ? "" : "hidden"}`}>
              <Select
                value={status}
                onChange={(v) => setStatus(v as ReviewStatus | "all")}
                options={[
                  { value: "pending", label: "Pending" },
                  { value: "approved", label: "Approved" },
                  { value: "rejected", label: "Dismissed" },
                  { value: "all", label: "Everything" },
                ]}
              />
            </div>
            <LiveIndicator state={liveState} />
          </div>
        }
      />

      <div className="mb-5 flex items-center gap-1 border-b border-[#eaeaea]" role="tablist">
        {([
          ["suggestions", "Suggestions", pendingCount],
          ["drafts", "Drafted replies", draftCount],
        ] as const).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            onClick={() => setView(key)}
            className={`-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-[13px] font-medium transition-colors ${
              view === key
                ? "border-[#0070f3] text-[#0a0a0a]"
                : "border-transparent text-[#666] hover:text-[#0a0a0a]"
            }`}
          >
            {label}
            {count > 0 && (
              <span className="rounded-full bg-[#f0f0f0] px-1.5 text-[11px] font-semibold tabular-nums text-[#555]">
                {count}
              </span>
            )}
          </button>
        ))}
      </div>

      {view === "drafts" && <SupportDrafts onCountChange={setDraftCount} />}

      {view === "suggestions" && (
        <>
      {loadError && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#fecaca] bg-[#fef2f2] px-3 py-2.5">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#b91c1c]" />
          <p className="text-sm text-[#b91c1c]">{loadError}</p>
        </div>
      )}

      {loading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl border border-[#eaeaea] bg-[#fafafa]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="card py-16 text-center">
          <Inbox className="mx-auto mb-3 h-8 w-8 text-[#ccc]" />
          <p className="text-sm font-medium text-[#333]">
            {status === "pending" ? "Nothing waiting on you" : "Nothing here"}
          </p>
          <p className="mt-1 text-[12.5px] text-[#999]">
            {status === "pending"
              ? "The nightly mailbox pass puts anything it is unsure about here."
              : "Try a different filter."}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item) => {
            const proposed = { ...item.proposed, ...edits[item.id] };
            const isEditing = editingId === item.id;
            const busy = busyId === item.id;
            const resolved = item.status !== "pending";

            return (
              <div
                key={item.id}
                className="card p-3 sm:p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md bg-[#f0f0f0] px-1.5 py-0.5 text-[11px] font-medium text-[#555]">
                        {KIND_LABEL[item.kind]}
                      </span>
                      {item.confidence === "low" && (
                        <span className="rounded-md bg-[#fffbeb] px-1.5 py-0.5 text-[11px] font-medium text-[#92400e]">
                          Low confidence
                        </span>
                      )}
                      {resolved && (
                        <span className="rounded-md bg-[#f0f0f0] px-1.5 py-0.5 text-[11px] font-medium text-[#666]">
                          {item.status === "approved" ? "Approved" : "Dismissed"}
                          {item.resolvedBy ? ` by ${item.resolvedBy}` : ""}
                        </span>
                      )}
                    </div>

                    <p className="truncate text-sm font-semibold text-[#0a0a0a]">
                      {proposed.name || item.senderAddress}
                    </p>

                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#666]">
                      <span className="inline-flex items-center gap-1">
                        <Mail className="h-3 w-3 shrink-0" />
                        {item.senderAddress}
                      </span>
                      {proposed.designation && (
                        <span className="inline-flex items-center gap-1">
                          <BriefcaseBusiness className="h-3 w-3 shrink-0" />
                          {proposed.designation}
                        </span>
                      )}
                      {proposed.phone && (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="h-3 w-3 shrink-0" />
                          {proposed.phone}
                        </span>
                      )}
                      {item.customerName && (
                        <span className="inline-flex items-center gap-1">
                          <Building2 className="h-3 w-3 shrink-0" />
                          {item.customerName}
                        </span>
                      )}
                    </div>

                    {item.evidence.reason && (
                      <p className="mt-2 text-[12.5px] text-[#888]">{item.evidence.reason}</p>
                    )}
                    {item.evidence.subject && (
                      <p className="mt-1 truncate text-[12.5px] text-[#999]">
                        &ldquo;{item.evidence.subject}&rdquo;
                        {item.evidence.receivedAt ? ` · ${formatWhen(item.evidence.receivedAt)}` : ""}
                      </p>
                    )}
                  </div>

                  {!resolved && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        onClick={() => setEditingId(isEditing ? null : item.id)}
                        disabled={busy}
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#eaeaea] text-[#666] transition-colors hover:bg-[#fafafa] disabled:opacity-50"
                        aria-label="Edit before approving"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => void resolve(item, "rejected")}
                        disabled={busy}
                        className="flex h-8 items-center gap-1.5 rounded-lg border border-[#eaeaea] px-2.5 text-[12.5px] font-medium text-[#666] transition-colors hover:bg-[#fafafa] disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        Not a contact
                      </button>
                      <button
                        onClick={() => void resolve(item, "approved")}
                        disabled={busy}
                        className="btn btn-primary btn-sm transition-opacity hover:opacity-90"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {busy ? "Saving…" : "Add"}
                      </button>
                    </div>
                  )}
                </div>

                {/* A sender we could not place needs a customer before it can
                    be approved, so the picker is part of the decision rather
                    than a separate trip to another page. */}
                {!resolved && !item.customerId && (
                  <div className="mt-3 border-t border-[#f4f4f4] pt-3">
                    <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-[#999]">
                      Which customer?
                    </p>
                    <div className="max-w-sm">
                      <Select
                        value={chosenCustomer[item.id] ?? ""}
                        onChange={(v) => setChosenCustomer((p) => ({ ...p, [item.id]: v }))}
                        options={[
                          { value: "", label: "Pick a customer…" },
                          ...customers.map((c) => ({ value: c.id, label: c.company })),
                        ]}
                      />
                    </div>
                  </div>
                )}

                {isEditing && !resolved && (
                  <div className="mt-3 grid grid-cols-1 gap-2 border-t border-[#f4f4f4] pt-3 sm:grid-cols-3">
                    {(["name", "designation", "phone"] as const).map((field) => (
                      <div key={field}>
                        <label className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-[#999]">
                          {field === "designation" ? "Title" : field}
                        </label>
                        <input
                          value={proposed[field]}
                          onChange={(e) => setEdit(item.id, field, e.target.value)}
                          className="w-full rounded-lg border border-[#eaeaea] bg-white px-2.5 py-1.5 text-sm text-[#0a0a0a] outline-none transition-colors focus:border-[#0070f3]"
                          placeholder={field === "phone" ? "(805) 555-0100" : ""}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
        </>
      )}
    </div>
  );
}
