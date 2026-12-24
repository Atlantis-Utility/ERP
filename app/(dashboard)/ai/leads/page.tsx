"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Header from "@/components/layout/Header";
import LiveIndicator from "@/components/ui/LiveIndicator";
import Select from "@/components/ui/Select";
import LeadDetailDrawer from "@/components/leads/LeadDetailDrawer";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { useToast } from "@/lib/toast";
import { useLeadsAccess } from "@/lib/leads-access";
import { getErrorMessage } from "@/lib/utils";
import {
  fetchLeadsPage,
  updateLead,
  EMPTY_FILTERS,
  type Lead,
  type LeadStatus,
} from "@/lib/db/leads";
import { captureReasons, quoteFrom, serviceFit, SERVICES, type ServiceKey } from "@/lib/leads/service-fit";
import {
  Phone, Globe, MapPin, Star, UserPlus, Check, X, Sparkles, AlertCircle, Inbox, MessageSquareWarning,
} from "lucide-react";

/**
 * What the nightly sweep found, as a list you work rather than a table you
 * search.
 *
 * The main Leads page holds twenty thousand rows from every import this
 * company has ever done; a day's twenty-five from the sweep are invisible in
 * there unless you know to search the word "prospector". This page is only
 * those, grouped by the day they arrived, with the three things a caller
 * actually does - ring it, mark it called, drop it - on the row itself.
 *
 * Deliberately read-only about everything else. Editing a lead, writing a
 * note, reading its history all open the same drawer the Leads page uses, so
 * there is one place those live and no second version to keep in step.
 */

/** One page is the whole queue: the sweep writes ~25 a day and this is not an archive. */
const PAGE_SIZE = 400;

type Lane = "to_call" | "contacted" | "all";

/** Stages that mean somebody has already picked this one up. */
const WORKED: LeadStatus[] = ["contacted", "follow_up", "interested", "appointment"];
/** Stages that mean it is closed out, one way or another. */
const CLOSED: LeadStatus[] = ["not_interested", "do_not_call"];

const STAGE_BADGE: Partial<Record<LeadStatus, { label: string; cls: string }>> = {
  contacted:      { label: "Called",        cls: "badge badge-blue"    },
  follow_up:      { label: "Follow up",     cls: "badge badge-amber"   },
  interested:     { label: "Interested",    cls: "badge badge-green"   },
  appointment:    { label: "Appointment",   cls: "badge badge-green"   },
  not_interested: { label: "Not interested", cls: "badge badge-neutral" },
  do_not_call:    { label: "Do not call",   cls: "badge badge-rose"    },
};

const DAY_MS = 86_400_000;

/** "Today" / "Yesterday" / "18th Dec" - the sweep's own batches, named the way you'd say them. */
function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "Undated";
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(d)) / DAY_MS);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const n = d.getDate();
  const suffix =
    n % 10 === 1 && n % 100 !== 11 ? "st" :
    n % 10 === 2 && n % 100 !== 12 ? "nd" :
    n % 10 === 3 && n % 100 !== 13 ? "rd" : "th";
  const month = d.toLocaleString("en-US", { month: "short" });
  const year = d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`;
  return `${n}${suffix} ${month}${year}`;
}

/** The key a day group sorts on: the calendar date, not the timestamp. */
function dayKey(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

/** 8056086403 -> (805) 608-6403, and anything else left as written. */
function prettyPhone(raw: string | undefined): string {
  const d = String(raw ?? "").replace(/\D/g, "");
  const ten = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  if (ten.length !== 10) return raw ?? "";
  return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
}

const hostOf = (url: string | undefined): string => {
  if (!url) return "";
  try {
    return new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The rating and review count the sweep stored in the description, if it did. */
function ratingOf(lead: Lead): { stars: string; reviews: string } | null {
  const m = /(\d+)\s+Google reviews? at\s+([\d.]+)/i.exec(lead.description ?? "");
  return m ? { reviews: m[1], stars: m[2] } : null;
}

export default function AiLeadsPage() {
  const toast = useToast();
  const access = useLeadsAccess();

  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const [lane, setLane] = useState<Lane>("to_call");
  const [town, setTown] = useState("");
  const [trade, setTrade] = useState("");
  const [service, setService] = useState("");
  const [onlyComplaints, setOnlyComplaints] = useState(false);

  const actor = useMemo(
    () => (access.myEmployeeId ? { id: access.myEmployeeId, name: access.myName } : null),
    [access.myEmployeeId, access.myName],
  );

  const load = useCallback(async () => {
    try {
      // Two lanes, two fetches: the filter takes one source at a time, and
      // both belong on this page. Intent leads are the rarer and better half,
      // so a failure to load them must not pass silently as an empty board.
      const [fit, intent] = await Promise.all([
        fetchLeadsPage({
          filters: { ...EMPTY_FILTERS, source: "prospector" },
          sort: "updated_at",
          desc: true,
          page: 0,
          pageSize: PAGE_SIZE,
        }),
        fetchLeadsPage({
          filters: { ...EMPTY_FILTERS, source: "linkedin_intent" },
          sort: "updated_at",
          desc: true,
          page: 0,
          pageSize: PAGE_SIZE,
        }),
      ]);
      setLeads([...intent, ...fit]);
      setLoadError(null);
    } catch (err) {
      setLoadError(getErrorMessage(err, "Could not load the sweep's leads"));
    } finally {
      setLoading(false);
    }
  }, []);

  const liveState = useLiveRefresh({
    intervalMs: 5 * 60_000,
    onRefresh: async () => { await load(); },
  });

  useEffect(() => {
    let cancelled = false;
    // queueMicrotask keeps the first setState out of the effect body, which
    // the React Compiler lint treats as an error (set-state-in-effect).
    queueMicrotask(() => { if (!cancelled) void load(); });
    return () => { cancelled = true; };
  }, [load]);

  /* ── Facets, worked out from what loaded rather than queried ──────────── */

  const towns = useMemo(() => {
    const seen = new Map<string, number>();
    for (const l of leads) {
      const city = (l.city ?? "").trim();
      if (city) seen.set(city, (seen.get(city) ?? 0) + 1);
    }
    return [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [leads]);

  const trades = useMemo(() => {
    const seen = new Map<string, number>();
    for (const l of leads) {
      const t = (l.businessType ?? "").trim();
      if (t) seen.set(t, (seen.get(t) ?? 0) + 1);
    }
    return [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [leads]);

  /**
   * The other towns each company name turns up in, across the whole board.
   *
   * Free - it is grouping rows we already hold, no extra scrape - and it is
   * the one thing here that is a reason to ring in its own right: four
   * branches with four phone bills is a conversation, one plumber is a
   * cold call.
   */
  const alsoIn = useMemo(() => {
    const norm = (n: string) =>
      n.toLowerCase()
        .replace(/\b(inc|llc|ltd|co|corp|company|the|and)\b/g, " ")
        .replace(/[^a-z ]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const towns = new Map<string, Set<string>>();
    for (const l of leads) {
      const k = norm(l.companyName);
      if (k.length < 6) continue;
      const set = towns.get(k) ?? new Set<string>();
      if (l.city) set.add(l.city.trim());
      towns.set(k, set);
    }
    const byLead = new Map<string, string[]>();
    for (const l of leads) {
      const set = towns.get(norm(l.companyName));
      const mine = (l.city ?? "").trim();
      byLead.set(l.id, set ? [...set].filter((t) => t && t !== mine) : []);
    }
    return byLead;
  }, [leads]);

  const visible = useMemo(() => {
    return leads.filter((l) => {
      if (town && (l.city ?? "").trim().toLowerCase() !== town.toLowerCase()) return false;
      if (trade && (l.businessType ?? "").trim().toLowerCase() !== trade.toLowerCase()) return false;
      if (service && !serviceFit(l).some((f) => f.key === service)) return false;
      if (onlyComplaints && !(l.tags ?? []).includes("phone-complaint")) return false;
      if (lane === "to_call") return l.status === "new";
      if (lane === "contacted") return WORKED.includes(l.status);
      return true;
    });
  }, [leads, lane, town, trade, service, onlyComplaints]);

  /** Day groups, newest first, each group's rows alphabetical so a town reads together. */
  const groups = useMemo(() => {
    const byDay = new Map<string, Lead[]>();
    for (const l of visible) {
      const key = dayKey(l.createdAt);
      const bucket = byDay.get(key);
      if (bucket) bucket.push(l);
      else byDay.set(key, [l]);
    }
    return [...byDay.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, rows]) => ({
        key,
        label: rows[0] ? dayLabel(rows[0].createdAt) : "Undated",
        rows: rows.sort((a, b) => {
          // A documented complaint is the strongest reason to ring, so it
          // goes to the top of its day rather than wherever the alphabet
          // happens to put it.
          const ac = (a.tags ?? []).includes("phone-complaint") ? 0 : 1;
          const bc = (b.tags ?? []).includes("phone-complaint") ? 0 : 1;
          return ac - bc || a.companyName.localeCompare(b.companyName);
        }),
      }));
  }, [visible]);

  const counts = useMemo(() => {
    const today = dayKey(new Date().toISOString());
    return {
      today: leads.filter((l) => dayKey(l.createdAt) === today).length,
      toCall: leads.filter((l) => l.status === "new").length,
      worked: leads.filter((l) => WORKED.includes(l.status)).length,
      closed: leads.filter((l) => CLOSED.includes(l.status)).length,
      complaints: leads.filter((l) => (l.tags ?? []).includes("phone-complaint")).length,
    };
  }, [leads]);

  /* ── The three things a caller does ───────────────────────────────────── */

  /** Optimistic: the row moves now, and goes back if the write is refused. */
  async function patch(lead: Lead, change: Partial<Lead>, said: string) {
    const before = leads;
    setBusyId(lead.id);
    setLeads((prev) => prev.map((l) => (l.id === lead.id ? { ...l, ...change } : l)));
    try {
      await updateLead(lead.id, change, actor);
      toast.success(said);
    } catch (err) {
      setLeads(before);
      toast.error(getErrorMessage(err, "That change was refused"));
    } finally {
      setBusyId(null);
    }
  }

  const take = (lead: Lead) =>
    patch(
      lead,
      { assignedTo: access.myEmployeeId, assignedToName: access.myName },
      `${lead.companyName} is yours`,
    );

  const markCalled = (lead: Lead) =>
    patch(lead, { status: "contacted" }, `${lead.companyName} marked called`);

  const markOut = (lead: Lead) =>
    patch(lead, { status: "not_interested" }, `${lead.companyName} closed out`);

  /* ── Render ───────────────────────────────────────────────────────────── */

  const laneCounts: Record<Lane, number> = {
    to_call: counts.toCall,
    contacted: counts.worked,
    all: leads.length,
  };

  return (
    <div>
      <Header
        title="AI Leads"
        subtitle={
          loading
            ? "Reading what the sweep has found"
            : `${counts.toCall} waiting to call, of ${leads.length} the daily sweep has found`
        }
        actions={<LiveIndicator state={liveState} />}
      />

      {loadError && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-ink-rose/25 bg-tint-rose px-3 py-2.5">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-ink-rose" />
          <p className="text-[13px] text-ink-rose">{loadError}</p>
        </div>
      )}

      {/* Where the queue stands. Four figures, because a caller's first
          question is "how many are left", not "how many exist". */}
      <div className="card mb-5 grid grid-cols-2 divide-x divide-y divide-line sm:grid-cols-4 sm:divide-y-0">
        {([
          ["Found today", counts.today],
          ["Waiting to call", counts.toCall],
          ["Picked up", counts.worked],
          ["Complaint on file", counts.complaints],
        ] as const).map(([label, n]) => (
          <div key={label} className="px-4 py-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-fg-muted">{label}</p>
            <p className="mt-1 font-display text-[28px] font-bold leading-none tabular-nums text-fg">{n}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="segmented" role="tablist">
          {([
            ["to_call", "To call"],
            ["contacted", "Picked up"],
            ["all", "Everything"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={lane === key}
              onClick={() => setLane(key)}
              className="segmented-item"
            >
              {label}
              <span className="ml-1.5 tabular-nums opacity-70">{laneCounts[key]}</span>
            </button>
          ))}
        </div>

        <button
          type="button"
          aria-pressed={onlyComplaints}
          onClick={() => setOnlyComplaints((v) => !v)}
          className="segmented-item"
          title="Only businesses whose own customers said, in the last three years, that the phone goes unanswered"
        >
          <MessageSquareWarning className="mr-1 inline h-3.5 w-3.5" />
          Complaint on file
          <span className="ml-1.5 tabular-nums opacity-70">{counts.complaints}</span>
        </button>

        <div className="ml-auto flex items-center gap-2">
          <div className="w-44">
            <Select
              value={town}
              onChange={setTown}
              placeholder="Every town"
              options={[
                { value: "", label: "Every town" },
                ...towns.map(([t, n]) => ({ value: t, label: `${t} (${n})` })),
              ]}
            />
          </div>
          <div className="w-52">
            <Select
              value={trade}
              onChange={setTrade}
              placeholder="Every trade"
              searchable
              options={[
                { value: "", label: "Every trade" },
                ...trades.map(([t, n]) => ({ value: t, label: `${t} (${n})` })),
              ]}
            />
          </div>
          <div className="w-48">
            <Select
              value={service}
              onChange={setService}
              placeholder="Any pitch"
              options={[
                { value: "", label: "Any pitch" },
                ...(Object.keys(SERVICES) as ServiceKey[]).map((k) => ({
                  value: k,
                  label: SERVICES[k].label,
                })),
              ]}
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card h-[66px] animate-pulse bg-surface-2" />
          ))}
        </div>
      ) : groups.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 px-6 py-14 text-center">
          <Inbox className="h-7 w-7 text-fg-subtle" />
          <p className="text-sm font-semibold text-fg">
            {leads.length === 0 ? "The sweep hasn't written anything yet" : "Nothing here"}
          </p>
          <p className="max-w-sm text-[12.5px] text-fg-muted">
            {leads.length === 0
              ? "It runs at 6am Pacific and adds the businesses it finds. Nothing to do until then."
              : "No lead matches this town, trade and stage together. Widen one of them."}
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map((group) => (
            <section key={group.key}>
              <div className="mb-2 flex items-baseline gap-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-fg-muted">
                  {group.label}
                </h2>
                <span className="text-[11px] tabular-nums text-fg-subtle">
                  {group.rows.length} {group.rows.length === 1 ? "business" : "businesses"}
                </span>
              </div>

              <div className="card divide-y divide-line overflow-hidden">
                {group.rows.map((lead) => {
                  const rating = ratingOf(lead);
                  const elsewhere = alsoIn.get(lead.id) ?? [];
                  const why = captureReasons(lead, elsewhere);
                  const pitch = serviceFit(lead);
                  const stage = STAGE_BADGE[lead.status];
                  const busy = busyId === lead.id;
                  const mine = Boolean(lead.assignedTo);
                  const editable = access.canEdit(lead);

                  return (
                    <div
                      key={lead.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setOpenId(lead.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setOpenId(lead.id);
                        }
                      }}
                      className={`flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-surface-2 ${
                        busy ? "opacity-60" : ""
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="truncate text-sm font-semibold text-fg">{lead.companyName}</p>
                          {stage && <span className={stage.cls}>{stage.label}</span>}
                          {(lead.tags ?? []).includes("phone-complaint") && (
                            <span className="badge badge-rose" title="A customer said so in a Google review">
                              <MessageSquareWarning className="h-3 w-3" />
                              Can&apos;t be reached
                            </span>
                          )}
                          {lead.priority === "medium" && (
                            <span
                              className="badge badge-brand"
                              title="A website and a real review count - the shape of a business worth ringing"
                            >
                              <Sparkles className="h-3 w-3" />
                              Worth a call
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[12.5px] text-fg-muted">
                          {[lead.businessType, lead.city].filter(Boolean).join(" · ")}
                          {rating && (
                            <>
                              {" · "}
                              <Star className="mb-px inline h-3 w-3 text-ink-amber" />{" "}
                              <span className="tabular-nums">{rating.stars}</span>{" "}
                              <span className="text-fg-subtle">({rating.reviews})</span>
                            </>
                          )}
                          {lead.assignedToName && ` · ${lead.assignedToName}`}
                        </p>

                        {/* What to ring them about, and why this one is on
                            the board at all. Both are read off the row - the
                            sweep buys a listing, not an intent signal, so
                            nothing here claims they asked us to call. */}
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {pitch.map((f) => (
                            <span
                              key={f.key}
                              className="badge badge-neutral"
                              title={`${SERVICES[f.key].blurb}\n\nWhy: ${f.why}`}
                            >
                              {f.label}
                            </span>
                          ))}
                        </div>
                        {quoteFrom(lead.description) ? (
                          <p className="mt-1.5 border-l-2 border-ink-rose/40 pl-2 text-[12.5px] italic text-fg">
                            {quoteFrom(lead.description)}
                          </p>
                        ) : (
                          why[0] && (
                            <p className="mt-1 text-[12px] text-fg-muted" title={why.join("\n")}>
                              {why[0]}
                              {why.length > 1 && (
                                <span className="text-fg-subtle"> · +{why.length - 1} more</span>
                              )}
                            </p>
                          )
                        )}
                      </div>

                      {/* The ways in. No email: the sweep buys places, not
                          contacts, so phone and website are all there is. */}
                      <div
                        className="flex items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                        role="presentation"
                      >
                        {lead.phone && (
                          <a
                            href={`tel:${lead.phone.replace(/\D/g, "")}`}
                            className="btn btn-secondary btn-sm tabular-nums"
                            title="Call"
                          >
                            <Phone />
                            {prettyPhone(lead.phone)}
                          </a>
                        )}
                        {lead.website && (
                          <a
                            href={lead.website.startsWith("http") ? lead.website : `https://${lead.website}`}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn-ghost btn-sm btn-icon"
                            title={hostOf(lead.website)}
                          >
                            <Globe />
                          </a>
                        )}
                        {lead.mapsPlaceId && (
                          <a
                            href={`https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(lead.mapsPlaceId)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn-ghost btn-sm btn-icon"
                            title="Hours, photos and reviews on Google"
                          >
                            <MapPin />
                          </a>
                        )}
                      </div>

                      {editable && (
                        <div
                          className="flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                          role="presentation"
                        >
                          {access.canAssign && !mine && (
                            <button
                              type="button"
                              disabled={busy || !access.myEmployeeId}
                              onClick={() => void take(lead)}
                              className="btn btn-ghost btn-sm btn-icon"
                              title="Assign to me"
                            >
                              <UserPlus />
                            </button>
                          )}
                          {lead.status === "new" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void markCalled(lead)}
                              className="btn btn-tinted btn-sm"
                            >
                              <Check />
                              Called
                            </button>
                          )}
                          {!CLOSED.includes(lead.status) && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void markOut(lead)}
                              className="btn btn-ghost btn-sm btn-icon"
                              title="Not interested"
                            >
                              <X />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {leads.length >= PAGE_SIZE && (
        <p className="mt-4 text-[12.5px] text-fg-muted">
          Showing the {PAGE_SIZE} most recent. Older sweep leads are on the Leads page.
        </p>
      )}

      {openId && <LeadDetailDrawer leadId={openId} onClose={() => { setOpenId(null); void load(); }} />}
    </div>
  );
}
