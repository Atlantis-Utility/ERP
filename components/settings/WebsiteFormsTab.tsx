"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, Plus, Trash2 } from "lucide-react";
import { logActivity } from "@/lib/activity-log";
import { useConfirm } from "@/lib/confirm";
import {
  addWebsiteFormRecipient,
  listWebsiteFormRecipients,
  removeWebsiteFormRecipient,
  setWebsiteFormRecipientActive,
  type WebsiteFormRecipient,
} from "@/lib/db/website-form-recipients";

/**
 * Settings > Website forms. Every form on atlantisutility.com goes to
 * customers@; the people listed here also get a short alert so a new
 * enquiry isn't lost in that inbox. Administrators only.
 */
export default function WebsiteFormsTab({ onSave }: { onSave: (msg: string) => void }) {
  const confirm = useConfirm();
  const [recipients, setRecipients] = useState<WebsiteFormRecipient[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    listWebsiteFormRecipients()
      .then(setRecipients)
      .catch((err: Error) => setLoadError(err.message));
  }, []);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setAdding(true);
    try {
      const added = await addWebsiteFormRecipient(email, name);
      setRecipients((list) => [...(list ?? []), added]);
      setEmail("");
      setName("");
      onSave("Added to website form alerts");
      logActivity({
        category: "settings",
        action: "Website form alert recipient added",
        detail: `Added ${added.email} to website form alerts`,
        metadata: { email: added.email },
      });
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setAdding(false);
    }
  }

  async function toggle(r: WebsiteFormRecipient) {
    setBusyId(r.id);
    try {
      await setWebsiteFormRecipientActive(r.id, !r.active);
      setRecipients((list) => list?.map((x) => (x.id === r.id ? { ...x, active: !r.active } : x)) ?? null);
      onSave(r.active ? "Alerts paused" : "Alerts turned on");
      logActivity({
        category: "settings",
        action: r.active ? "Website form alerts paused" : "Website form alerts turned on",
        detail: `${r.active ? "Paused" : "Turned on"} website form alerts for ${r.email}`,
        metadata: { email: r.email },
      });
    } catch (err) {
      onSave((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function remove(r: WebsiteFormRecipient) {
    const ok = await confirm({
      title: "Remove from website form alerts?",
      description: `${r.email} will stop getting an alert when someone submits a form on the website. Enquiries still go to customers@.`,
      confirmLabel: "Remove",
    });
    if (!ok) return;
    setBusyId(r.id);
    try {
      await removeWebsiteFormRecipient(r.id);
      setRecipients((list) => list?.filter((x) => x.id !== r.id) ?? null);
      onSave("Removed from website form alerts");
      logActivity({
        category: "settings",
        action: "Website form alert recipient removed",
        detail: `Removed ${r.email} from website form alerts`,
        metadata: { email: r.email },
      });
    } catch (err) {
      onSave((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="bg-white border border-[#eaeaea] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#f4f4f4]">
          <p className="text-sm font-semibold text-[#0a0a0a]">Website form alerts</p>
          <p className="text-[10px] text-[#999] mt-0.5">
            Every form on atlantisutility.com goes to customers@. The people below also get an email alert
            when someone submits one, so it isn&apos;t missed. Changes apply to the next submission.
          </p>
        </div>

        <form onSubmit={add} className="px-5 py-4 border-b border-[#f4f4f4] flex flex-wrap items-start gap-2">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@atlantisutility.com"
            aria-label="Email"
            className="flex-1 min-w-52 text-sm px-3 py-2 rounded-lg border border-[#eaeaea] focus:outline-none focus:border-[#0a0a0a]"
          />
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (optional)"
            aria-label="Name"
            className="w-44 text-sm px-3 py-2 rounded-lg border border-[#eaeaea] focus:outline-none focus:border-[#0a0a0a]"
          />
          <button
            type="submit"
            disabled={adding}
            className="flex items-center gap-1.5 text-sm font-medium px-3.5 py-2 rounded-lg bg-[#0a0a0a] text-white hover:bg-[#222] disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            {adding ? "Adding…" : "Add"}
          </button>
          {formError && <p className="w-full text-xs text-[#dc2626]">{formError}</p>}
        </form>

        {loadError ? (
          <p className="text-sm text-[#dc2626] text-center py-8">{loadError}</p>
        ) : recipients === null ? (
          <p className="text-sm text-[#999] text-center py-8">Loading…</p>
        ) : recipients.length === 0 ? (
          <p className="text-sm text-[#999] text-center py-8">
            Nobody gets alerts yet. Enquiries still go to customers@.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-130">
              <thead>
                <tr className="border-b border-[#f4f4f4] bg-[#fafafa]">
                  {["Person", "Alerts", ""].map((h) => (
                    <th key={h} className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-4 py-3">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {recipients.map((r) => {
                  const busy = busyId === r.id;
                  return (
                    <tr key={r.id} className="border-b border-[#f8f8f8] last:border-0 hover:bg-[#fafafa] transition-colors">
                      <td className="px-4 py-3">
                        <p className="text-sm font-medium text-[#0a0a0a]">{r.name || r.email.split("@")[0]}</p>
                        <p className="text-xs text-[#666]">{r.email}</p>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full ${
                          r.active ? "bg-[#0a0a0a] text-white" : "bg-[#f5f5f5] text-[#666]"
                        }`}>
                          {r.active ? <Bell className="w-3 h-3" /> : <BellOff className="w-3 h-3" />}
                          {r.active ? "On" : "Paused"}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            onClick={() => toggle(r)}
                            disabled={busy}
                            className="text-xs font-medium px-3 py-1.5 rounded-lg border border-[#eaeaea] text-[#0a0a0a] hover:bg-[#f5f5f5] disabled:opacity-50"
                          >
                            {r.active ? "Pause" : "Turn on"}
                          </button>
                          <button
                            onClick={() => remove(r)}
                            disabled={busy}
                            aria-label={`Remove ${r.email}`}
                            className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border border-[#fecaca] text-[#dc2626] hover:bg-[#fef2f2] disabled:opacity-50"
                          >
                            <Trash2 className="w-3 h-3" /> Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
