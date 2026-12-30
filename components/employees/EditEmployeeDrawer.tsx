"use client";

import { useState, useEffect, useRef } from "react";
import DateTimePicker from "@/components/ui/DateTimePicker";
import { useRouter } from "next/navigation";
import Drawer from "@/components/ui/Drawer";
import FormField, { inputClass } from "@/components/ui/FormField";
import Select from "@/components/ui/Select";
import AvatarEditor from "@/components/ui/AvatarEditor";
import { updateEmployee, updateEmployeeAccess, removeEmployee } from "@/lib/db/employees";
import { logActivity } from "@/lib/activity-log";
import { NAV_PAGES } from "@/lib/nav-pages";
import { defaultPageOptions, optionsForPage, PAGE_OPTIONS } from "@/lib/page-options";
import { availableWidgets, defaultDashboardWidgets, isGrantOnly } from "@/lib/dashboard-widgets";
import { MessagesAccessField, TextingNumberField, AiAccessField, useTextingNumbers } from "@/components/employees/MessagingAccessFields";
import { ALL_MESSAGES, scopeOf, type MessagesScope } from "@/lib/messages/scope";
import { aiAbilitiesOf } from "@/lib/ai-access";
import { Check, Lock, Mail } from "lucide-react";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { getErrorMessage } from "@/lib/utils";
import { useToast } from "@/lib/toast";
import { useAuth } from "@/lib/auth-context";
import type { Employee, EmployeeStatus, AccessRole } from "@/lib/mock-data";

interface Props {
  open: boolean;
  onClose: () => void;
  employee: Employee;
}

const PAGE_SECTIONS = Array.from(new Set(NAV_PAGES.map((p) => p.section)));

/**
 * The pages one "AI access" switch grants.
 *
 * Review is in here even though the sidebar files it under Operations: what
 * lands on it is the sweep's contact suggestions and the support agent's
 * drafted replies, so granting the AI pages without it hands somebody a
 * queue they cannot clear. Grouping it here does not move it in the menu.
 */
const AI_PAGES = ["/ai/leads", "/ai/support", "/review"];

export default function EditEmployeeDrawer({ open, onClose, employee }: Props) {
  const router = useRouter();
  const { authUser } = useAuth();
  const isAdmin = authUser?.isAdmin ?? false;
  const [form, setForm] = useState({
    name:       employee.name,
    email:      employee.email,
    phone:      employee.phone ?? "",
    role:       employee.role,
    accessRole: (employee.accessRole ?? "Contributor") as AccessRole,
    status:     employee.status,
    location:   employee.location,
    startDate:  employee.startDate,
    avatar:     employee.avatar ?? "",
    gender:     employee.gender ?? "",
  });
  const [access, setAccess] = useState<string[]>([]);
  const [dashboard, setDashboard] = useState<string[]>([]);
  // Grants inside a page they hold - see lib/page-options.ts.
  const [pageOptions, setPageOptions] = useState<string[]>([]);
  // How much of Messages they see, and what AI does for them.
  const [messagesScope, setMessagesScope] = useState<MessagesScope>(ALL_MESSAGES);
  const [aiAbilities, setAiAbilities] = useState<string[]>([]);
  // Not a grant: whether the nightly job reads this person's mailbox.
  const [emailIntel, setEmailIntel] = useState(false);
  const [smsAlerts, setSmsAlerts] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<keyof typeof form, string>>>({});
  const [saving, setSaving]           = useState(false);
  const [saveError, setSaveError]     = useState("");
  const [inviting, setInviting]       = useState(false);
  const { success, error: notifyError } = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting]       = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);

  // The form is long (Page Access alone can run past a screen's height), and
  // the Save button lives in a fixed footer, so a validation or save error
  // can land off-screen above the fold, looking like the click did nothing.
  useEffect(() => {
    if (saveError || Object.keys(errors).length > 0) {
      errorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [saveError, errors]);

  // Keyed on [open, employee.id] rather than the whole `employee` object:
  // that object comes from a live Supabase subscription in the parent page
  // and gets a brand-new reference on every unrelated background refetch
  // (including the reconnect a browser tab does when it regains focus after
  // being backgrounded). Depending on the whole object meant any of those
  // incidental updates would silently wipe whatever the admin was mid-typing.
  // Re-hydrating only when the drawer opens or switches to a different
  // employee is the actual intent here.
  useEffect(() => {
    if (!open) return;
    setForm({
      name:       employee.name,
      email:      employee.email,
      phone:      employee.phone ?? "",
      role:       employee.role,
      accessRole: (employee.accessRole ?? "Contributor") as AccessRole,
      status:     employee.status,
      location:   employee.location,
      startDate:  employee.startDate,
      avatar:     employee.avatar ?? "",
      gender:     employee.gender ?? "",
    });
    setErrors({});
    setAccess(employee.access ?? []);
    setDashboard(employee.dashboard ?? defaultDashboardWidgets(employee.access));
    setPageOptions(
      employee.pageOptions ?? defaultPageOptions(employee.accessRole === "Administrator"),
    );
    // No default here, deliberately: absent means off, for everyone.
    setEmailIntel(employee.emailIntel === true);
    setSmsAlerts(employee.smsAlerts === true);
    setMessagesScope(scopeOf(employee.messagesScope));
    setAiAbilities(aiAbilitiesOf(employee.aiAccess));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employee.id]);

  function set(field: keyof typeof form, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
    if (saveError) setSaveError("");
  }

  function togglePage(href: string) {
    setAccess((prev) =>
      prev.includes(href) ? prev.filter((h) => h !== href) : [...prev, href]
    );
  }

  // What the AI access switch reads, and what the mailbox toggle is allowed
  // to be. Derived rather than stored, so a page revoked singly in Page
  // Access above turns the switch off here without a second source of truth.
  const aiAccess = AI_PAGES.every((page) => access.includes(page));
  const companyAddress = form.email.trim().toLowerCase().endsWith("@atlantisutility.com");
  // The checkbox cannot be ticked without both, so never save it with either
  // missing - a stale true would otherwise keep reading a mailbox the UI
  // shows as off.
  const mailboxOn = emailIntel && companyAddress && aiAccess;

  // A US mobile, the same shape the PBX will accept. Checked here rather
  // than imported from lib/calendar-alerts/sms so this client component
  // doesn't drag the RingLogix module into the browser bundle.
  const digits = form.phone.replace(/\D/g, "");
  const hasMobile = digits.length === 10 || (digits.length === 11 && digits.startsWith("1"));
  const smsOn = smsAlerts && hasMobile;

  function toggleAiAccess() {
    if (!isAdmin) return;
    if (aiAccess) {
      setAccess((prev) => prev.filter((page) => !AI_PAGES.includes(page)));
      // Nothing left for the nightly read to write to.
      setEmailIntel(false);
    } else {
      setAccess((prev) => Array.from(new Set([...prev, ...AI_PAGES])));
    }
  }

  function validate() {
    const errs: Partial<Record<keyof typeof form, string>> = {};
    if (!form.name.trim())     errs.name     = "Name is required";
    if (!form.email.trim())    errs.email    = "Email is required";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) errs.email = "Invalid email";
    if (!form.role.trim())     errs.role     = "Role is required";
    if (!form.location.trim()) errs.location = "Location is required";
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  /**
   * Creates the login if it doesn't exist yet and emails a link to set a
   * password. Admin-only, and the route checks that too: the UI hiding a
   * button has never been a permission.
   */
  // Which panels are even offerable, from the page grants as they stand in
  // this form rather than as they were saved: ticking Leads should make the
  // leads panels appear without saving first.
  const offerable = availableWidgets(access);
  const panels = offerable.filter((w) => !w.optOut);
  const headline = offerable.filter((w) => w.optOut);
  const kpisOn = form.accessRole === "Administrator" || dashboard.includes("kpis");
  const holdsMessages = access.includes("/messages");
  const [numbers, setNumbers] = useTextingNumbers(form.email, open && isAdmin);

  async function sendInvite() {
    setInviting(true);
    try {
      const res = await fetch("/api/auth/password-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.email.trim(), kind: "invite" }),
      });
      const body = (await res.json()) as { ok?: boolean; created?: boolean; error?: string };
      if (!res.ok) throw new Error(body.error ?? "Couldn't send the link");
      success(
        body.created
          ? `Login created. ${form.email.trim()} can set a password from the link.`
          : `Sent ${form.email.trim()} a link to set a new password.`,
      );
    } catch (err) {
      notifyError(getErrorMessage(err, "Couldn't send the sign-in link"));
    } finally {
      setInviting(false);
    }
  }

  async function handleSave() {
    if (!validate()) return;
    setSaving(true);
    setSaveError("");
    const patch: Partial<Employee> = {
      name:       form.name.trim(),
      email:      form.email.trim().toLowerCase(),
      phone:      form.phone.trim(),
      role:       form.role.trim(),
      status:     form.status as EmployeeStatus,
      location:   form.location.trim(),
      startDate:  form.startDate,
      avatar:     form.avatar,
      gender:     (form.gender || undefined) as Employee["gender"],
    };
    try {
      await updateEmployee(employee.id, patch);
      // Access role and page access are permission grants: only admins can
      // change them, enforced server-side too (see updateEmployeeAccess).
      if (isAdmin) {
        await updateEmployeeAccess(employee.id, {
          access,
          accessRole: form.accessRole,
          dashboard,
          // Dropping a page drops what was granted inside it, so revoking
          // Customers can't leave a billing grant behind to come back to
          // life the next time somebody re-grants the page.
          pageOptions: pageOptions.filter((key) =>
            PAGE_OPTIONS.some((o) => o.key === key && access.includes(o.page)),
          ),
          emailIntel: mailboxOn,
          smsAlerts: smsOn,
          // The extension rides along so Messages can tell their own
          // colleague chats apart without asking the portal each time.
          messagesScope: { ...messagesScope, extension: numbers?.extension ?? undefined },
          aiAccess: aiAbilities,
        });
      }
    } catch (err) {
      console.error("[EditEmployeeDrawer] Failed to update:", JSON.stringify(err, Object.getOwnPropertyNames(err ?? {})), err);
      setSaveError(getErrorMessage(err, "Failed to save. Please try again."));
      setSaving(false);
      return;
    }

    // The database write already succeeded; logging is best-effort, so a
    // failure here must not be reported as "the save failed" or block the close.
    // Page-access changes reach the sidebar via auth-context's live Supabase
    // subscription on the employee row, not a local mirror.
    try {
      logActivity({
        category: "employees",
        action: "Employee updated",
        detail: `Updated profile for ${patch.name ?? employee.name}`,
        metadata: { employeeId: employee.id },
      });
    } catch (err) {
      console.error("[EditEmployeeDrawer] Post-save side effect failed (update itself succeeded):", getErrorMessage(err, String(err)));
    }
    setSaving(false);
    onClose();
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      await removeEmployee(employee.id);
      logActivity({
        category: "employees",
        action: "Employee removed",
        detail: `Removed ${employee.name} (${employee.role})`,
        metadata: { employeeId: employee.id },
      });
      onClose();
      router.push("/employees");
    } catch (err) {
      console.error("[EditEmployeeDrawer] Delete failed:", JSON.stringify(err, Object.getOwnPropertyNames(err ?? {})), err);
      // This used to be console-only, so a refused delete looked like a
      // delete that worked until the list refreshed and the person was
      // still there. The commonest refusal by far is the foreign key from
      // user_profiles, which is worth naming rather than showing raw.
      const code = (err as { code?: string } | null)?.code;
      notifyError(
        code === "23503"
          ? `${employee.name} still has a sign-in linked to this record. Run supabase/migration-employee-delete.sql, then try again.`
          : getErrorMessage(err, "Could not delete this employee"),
      );
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Edit Profile"
      subtitle={`Editing ${employee.name}`}
      footer={
        <>
          <button
            onClick={onClose}
            className="btn btn-secondary btn-sm"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="btn btn-primary btn-sm"
          >
            {saving ? "Saving..." : "Save Changes"}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div ref={errorRef} />
        {saveError && (
          <div className="bg-[#fff5f5] border border-[#fecaca] text-[#dc2626] text-sm px-4 py-3 rounded-lg">
            {saveError}
          </div>
        )}

        <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-3">Basic Information</p>

        <div className="flex items-center gap-4">
          <AvatarEditor
            name={form.name}
            email={form.email}
            value={form.avatar}
            onChange={(id) => set("avatar", id)}
            gender={form.gender}
            onGenderChange={(g) => set("gender", g)}
            footnote="Saved with the profile"
          />
          <div className="flex-1 min-w-0">
            <FormField label="Full Name" required error={errors.name}>
              <input className={inputClass} value={form.name} onChange={(e) => set("name", e.target.value)} />
            </FormField>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <FormField label="Email" required error={errors.email}>
            <input className={inputClass} type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
          </FormField>
          <FormField label="Phone" error={errors.phone}>
            <input className={inputClass} placeholder="+1 (415) 555-0100" value={form.phone} onChange={(e) => set("phone", e.target.value)} />
          </FormField>
        </div>

        {isAdmin && (
          <div className="border-t border-[#f7f7f7] pt-4">
            <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-2">Sign-in</p>
            <div className="flex items-start gap-3 justify-between">
              <p className="text-[11px] text-[#999] leading-relaxed max-w-xs">
                {/* The Microsoft button needs a tenant account. Anyone
                    outside it signs in with an email and a password, which
                    they set themselves from this link. */}
                Emails {form.email.trim() || "them"} a link to set a password. For anyone who can&apos;t use the
                Microsoft button. Sending it again replaces the last link.
              </p>
              <button
                type="button"
                onClick={sendInvite}
                disabled={inviting || !form.email.trim()}
                className="btn btn-secondary btn-sm shrink-0"
              >
                <Mail className="w-3.5 h-3.5" />
                {inviting ? "Sending…" : "Send sign-in link"}
              </button>
            </div>
          </div>
        )}

        <div className="border-t border-[#f7f7f7] pt-4">
          <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-3">Role</p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <FormField label="Job Title / Role" required error={errors.role}>
            <input className={inputClass} value={form.role} onChange={(e) => set("role", e.target.value)} />
          </FormField>
          <FormField label="Status">
            <Select
              value={form.status}
              onChange={(v) => set("status", v)}
              options={[
                { value: "active", label: "Active" },
                { value: "remote", label: "Remote" },
                { value: "on-leave", label: "On Leave" },
              ]}
            />
          </FormField>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <FormField label="Access Role" hint={isAdmin ? "Workspace permissions" : "Only admins can change this"}>
            {isAdmin ? (
              <Select
                value={form.accessRole}
                onChange={(v) => set("accessRole", v)}
                options={[
                  { value: "Administrator", label: "Administrator: Full access" },
                  { value: "Manager", label: "Manager: Manage teams & projects" },
                  { value: "Analyst", label: "Analyst: View & export data" },
                  { value: "Contributor", label: "Contributor: Add & edit content" },
                  { value: "Viewer", label: "Viewer: Read only" },
                ]}
              />
            ) : (
              <div className="flex items-center gap-2 text-sm text-[#666] border border-[#eaeaea] bg-[#fafafa] rounded-lg px-3 py-2">
                <Lock className="w-3.5 h-3.5 text-[#bbb] shrink-0" />
                {form.accessRole}
              </div>
            )}
          </FormField>
          <FormField label="Start Date">
            <DateTimePicker
              value={form.startDate}
              onChange={(v) => set("startDate", v)}
              dateOnly
              floating
              placeholder="Pick a start date"
            />
          </FormField>
        </div>

        <div className="border-t border-[#f7f7f7] pt-4">
          <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-3">Location</p>
        </div>

        <FormField label="Location" required error={errors.location}>
          <input className={inputClass} value={form.location} onChange={(e) => set("location", e.target.value)} />
        </FormField>

        <div className="border-t border-[#f7f7f7] pt-4">
          <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-1">Dashboard</p>
          <p className="text-[12.5px] text-[#999] mb-3">
            {/* The dashboard itself isn't grantable: it's where sign-in
                lands. What's on it is. */}
            Everyone has the dashboard. These are the panels on it, and only the ones their pages support:
            tick Leads below and the leads panels appear here.
            {form.accessRole === "Administrator" &&
              " An administrator sees all of them bar the clock and the call tally, which are theirs only if you tick them."}
          </p>
          <div className="space-y-1.5 mb-4">
            {offerable.length === 0 && (
              <p className="text-[12.5px] text-[#bbb] px-3 py-2 border border-dashed border-[#eaeaea] rounded-lg">
                Grant a page below and its panels show up here. Today&apos;s schedule is always on.
              </p>
            )}
            {panels.map((w) => {
              // An administrator holds every panel already, so the boxes
              // are ticked and fixed - except the clock, which is handed
              // out one person at a time whoever they are.
              const fixed = form.accessRole === "Administrator" && !isGrantOnly(w.key);
              const on = fixed || dashboard.includes(w.key);
              return (
                <label
                  key={w.key}
                  className={`flex items-start gap-2.5 px-3 py-2 rounded-lg border transition-colors ${
                    isAdmin && !fixed ? "cursor-pointer hover:bg-[#fafafa]" : "cursor-not-allowed opacity-70"
                  } ${on ? "border-[#0a0a0a] bg-[#fafafa]" : "border-[#eaeaea]"}`}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!isAdmin || fixed}
                    onChange={() =>
                      setDashboard((prev) =>
                        prev.includes(w.key) ? prev.filter((k) => k !== w.key) : [...prev, w.key],
                      )
                    }
                    className="mt-0.5 w-3.5 h-3.5 accent-[#0a0a0a] cursor-pointer"
                  />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-[#0a0a0a]">{w.label}</span>
                    <span className="block text-[11px] text-[#999]">{w.hint}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {kpisOn && headline.length > 0 && (
            <div className="mb-4">
              <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-1.5">Headline numbers</p>
              <div className="space-y-1.5 ml-3">
                {headline.map((w) => {
                  const on = !dashboard.includes(`-${w.key}`);
                  return (
                    <label
                      key={w.key}
                      className={`flex items-center gap-2.5 px-3 py-1.5 rounded-lg border transition-colors ${
                        isAdmin ? "cursor-pointer hover:bg-[#fafafa]" : "cursor-not-allowed opacity-70"
                      } ${on ? "border-[#0a0a0a] bg-[#fafafa]" : "border-[#eaeaea]"}`}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!isAdmin}
                        onChange={() =>
                          setDashboard((prev) =>
                            on ? [...prev, `-${w.key}`] : prev.filter((k) => k !== `-${w.key}`),
                          )
                        }
                        className="w-3.5 h-3.5 accent-[#0a0a0a] cursor-pointer"
                      />
                      <span className="text-[13px] font-medium text-[#0a0a0a]">{w.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {isAdmin && holdsMessages && (
          <div className="border-t border-[#f7f7f7] pt-4 space-y-3">
            <div>
              <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-2">Messages access</p>
              <MessagesAccessField
                scope={messagesScope}
                onChange={setMessagesScope}
                numbers={numbers?.numbers ?? null}
                disabled={!isAdmin}
                isAdminRole={form.accessRole === "Administrator"}
              />
            </div>
            <TextingNumberField
              email={form.email.trim().toLowerCase()}
              data={numbers}
              onAssigned={(number, ext) =>
                setNumbers((prev) =>
                  prev ? { ...prev, numbers: prev.numbers.map((n) => (n.number === number ? { ...n, dest: ext, goesTo: `extension ${ext}` } : n)) } : prev,
                )
              }
              onDone={(message, ok) => (ok ? success(message) : notifyError(message))}
            />
          </div>
        )}

        <div className="border-t border-[#f7f7f7] pt-4">
          <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-1">Page Access</p>
          <p className="text-[12.5px] text-[#999] mb-3 flex items-center gap-1.5">
            {access.length} of {NAV_PAGES.length} pages granted
            {!isAdmin && (
              <span className="inline-flex items-center gap-1 text-[#bbb]">
                <Lock className="w-3 h-3" /> only admins can change this
              </span>
            )}
          </p>
        </div>

        <div className="space-y-4">
          {PAGE_SECTIONS.map((section) => {
            const pages = NAV_PAGES.filter((p) => p.section === section);
            const hrefs = pages.map((p) => p.href);
            const sectionOptions = pages.flatMap((p) => optionsForPage(p.href));
            const allGranted = hrefs.every((h) => access.includes(h));
            return (
              <div key={section}>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <p className="text-[11px] font-semibold text-[#bbb] uppercase tracking-widest">{section}</p>
                  {/* RingLogix alone is eleven pages; granting a whole area
                      shouldn't be eleven clicks. */}
                  {isAdmin && pages.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setAccess((prev) =>
                          allGranted
                            ? prev.filter((h) => !hrefs.includes(h))
                            : [...new Set([...prev, ...hrefs])]
                        )
                      }
                      className="text-[11px] font-medium text-[#999] hover:text-[#0a0a0a] transition-colors"
                    >
                      {allGranted ? "Clear all" : "Select all"}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {pages.map((page) => {
                    // The dashboard is everyone's now, so its checkbox
                    // would be a control that does nothing: shown as
                    // always on instead, with the panels above deciding
                    // what it actually contains.
                    if (page.href === "/") {
                      return (
                        <span
                          key={page.href}
                          data-tip="Everyone has the dashboard. The panels on it are granted above."
                          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium px-3 py-1.5 rounded-lg border bg-[#f5f5f5] text-[#666] border-[#eaeaea]"
                        >
                          <Check className="w-3 h-3 shrink-0" />
                          {page.label}
                          <span className="text-[11px] text-[#bbb]">always</span>
                        </span>
                      );
                    }
                    const granted = access.includes(page.href);
                    if (!isAdmin) {
                      return (
                        <span
                          key={page.href}
                          className={`inline-flex items-center gap-1.5 text-[12.5px] font-medium px-3 py-1.5 rounded-lg border ${
                            granted
                              ? "bg-[#f5f5f5] text-[#666] border-[#eaeaea]"
                              : "bg-white text-[#ccc] border-[#f0f0f0]"
                          }`}
                        >
                          {granted && <Check className="w-3 h-3 shrink-0" />}
                          {page.label}
                        </span>
                      );
                    }
                    return (
                      <button
                        key={page.href}
                        type="button"
                        onClick={() => togglePage(page.href)}
                        className={`inline-flex items-center gap-1.5 text-[12.5px] font-medium px-3 py-1.5 rounded-lg border transition-all ${
                          granted
                            ? "bg-[#0a0a0a] text-white border-[#0a0a0a] hover:bg-[#333]"
                            : "bg-white text-[#999] border-[#eaeaea] hover:border-[#aaa] hover:text-[#555]"
                        }`}
                      >
                        {granted && <Check className="w-3 h-3 shrink-0" />}
                        {page.label}
                      </button>
                    );
                  })}
                </div>

                {/* Grants that sit inside a page rather than opening one.
                    They hang under the page they belong to, because on
                    their own they mean nothing: the Customers page is what
                    shows the balance. */}
                {sectionOptions.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {sectionOptions.map((opt) => {
                      const pageLabel = NAV_PAGES.find((p) => p.href === opt.page)?.label ?? opt.page;
                      const pageGranted = access.includes(opt.page);
                      // Not fixed for administrators. They start with it,
                      // but the box is theirs to untick - on their own
                      // record as much as anyone's, which is the only way
                      // to see what the people they withhold it from see.
                      const on = pageGranted && pageOptions.includes(opt.key);
                      const locked = !isAdmin || !pageGranted;
                      return (
                        <label
                          key={opt.key}
                          className={`flex items-start gap-2.5 px-3 py-2 rounded-lg border transition-colors ${
                            locked ? "cursor-not-allowed opacity-70" : "cursor-pointer hover:bg-[#fafafa]"
                          } ${on ? "border-[#0a0a0a] bg-[#fafafa]" : "border-[#eaeaea]"}`}
                        >
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={locked}
                            onChange={() =>
                              setPageOptions((prev) =>
                                prev.includes(opt.key)
                                  ? prev.filter((k) => k !== opt.key)
                                  : [...prev, opt.key],
                              )
                            }
                            className="mt-0.5 w-3.5 h-3.5 accent-[#0a0a0a] cursor-pointer"
                          />
                          <span className="min-w-0">
                            <span className="block text-[13px] font-medium text-[#0a0a0a]">{opt.label}</span>
                            <span className="block text-[11px] text-[#999]">
                              {pageGranted ? opt.hint : `Grant ${pageLabel} above first.`}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* AI access. One switch for the three pages the AI features live
            on, because granting two of the three is how somebody ends up
            with a queue and nowhere to clear it.

            The mailbox toggle stays a separate, explicit opt-in inside it.
            It is the one control here that does something TO a person
            rather than showing something to them, and a master switch that
            quietly started reading somebody's mail would be exactly the
            kind of consent nobody gave. */}
        <div className="border-t border-[#f7f7f7] pt-4">
          <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-1">AI access</p>
          <p className="text-[12.5px] text-[#999] mb-3">
            Off for everyone until you turn it on, one person at a time.
          </p>

          <div className="space-y-2">
            <label
              className={`flex items-start gap-2.5 px-3 py-2 rounded-lg border transition-colors ${
                isAdmin ? "cursor-pointer hover:bg-[#fafafa]" : "cursor-not-allowed opacity-70"
              } ${aiAccess ? "border-[#0a0a0a] bg-[#fafafa]" : "border-[#eaeaea]"}`}
            >
              <input
                type="checkbox"
                checked={aiAccess}
                disabled={!isAdmin}
                onChange={toggleAiAccess}
                className="mt-0.5 w-3.5 h-3.5 accent-[#0a0a0a] cursor-pointer"
              />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-[#0a0a0a]">
                  Give this person the AI features
                </span>
                <span className="block text-[11px] text-[#999]">
                  AI Leads, Support Agent and Review. Each one is still listed
                  under Page Access above, so you can grant them singly if you
                  need to.
                </span>
              </span>
            </label>

            <div className="ml-6">
              <p className="text-[11px] text-[#999] mb-1.5">What AI does for them, one at a time:</p>
              <AiAccessField
                value={aiAbilities}
                onChange={setAiAbilities}
                disabled={!isAdmin}
                access={access}
                onTogglePage={togglePage}
              />
            </div>

            <label
              className={`flex items-start gap-2.5 px-3 py-2 ml-6 rounded-lg border transition-colors ${
                isAdmin && companyAddress && aiAccess
                  ? "cursor-pointer hover:bg-[#fafafa]"
                  : "cursor-not-allowed opacity-70"
              } ${mailboxOn ? "border-[#0a0a0a] bg-[#fafafa]" : "border-[#eaeaea]"}`}
            >
              <input
                type="checkbox"
                checked={mailboxOn}
                disabled={!isAdmin || !companyAddress || !aiAccess}
                onChange={() => setEmailIntel((prev) => !prev)}
                className="mt-0.5 w-3.5 h-3.5 accent-[#0a0a0a] cursor-pointer"
              />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-[#0a0a0a]">
                  Read this mailbox each night
                </span>
                <span className="block text-[11px] text-[#999]">
                  {!companyAddress
                    ? "Only a company mailbox can be read. This address isn't one."
                    : !aiAccess
                      ? "Turn the AI features on first - this writes to the pages above."
                      : "Finds new customer contacts in their mail and writes them a daily " +
                        "summary on Tasks. Their subject lines stay theirs: administrators " +
                        "cannot read another person's review queue. Tell them before you " +
                        "switch this on."}
                </span>
              </span>
            </label>

            {/* Not nested under AI access, and deliberately so: being told
                about your own day is not a page you are being given, and
                tying it to the AI grant would mean granting somebody three
                pages they never asked for just to text them. Its gate is
                the mobile number, because that is the only thing that can
                actually make it work. */}
            <label
              className={`flex items-start gap-2.5 px-3 py-2 rounded-lg border transition-colors ${
                isAdmin && hasMobile ? "cursor-pointer hover:bg-[#fafafa]" : "cursor-not-allowed opacity-70"
              } ${smsOn ? "border-[#0a0a0a] bg-[#fafafa]" : "border-[#eaeaea]"}`}
            >
              <input
                type="checkbox"
                checked={smsOn}
                disabled={!isAdmin || !hasMobile}
                onChange={() => setSmsAlerts((prev) => !prev)}
                className="mt-0.5 w-3.5 h-3.5 accent-[#0a0a0a] cursor-pointer"
              />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-[#0a0a0a]">
                  Text them about their calendar
                </span>
                <span className="block text-[11px] text-[#999]">
                  {!hasMobile
                    ? "Needs a US mobile number in the Phone field above."
                    : "Each morning, one text to the Phone number above listing what is " +
                      "coming up that they would miss while away. Routine and blocked-out " +
                      "time is left out. At most one message a day, and nothing is sent on " +
                      "a quiet day."}
                </span>
              </span>
            </label>
          </div>
        </div>

        {/* Danger zone */}
        <div className="border-t border-[#f7f7f7] pt-4 mt-2">
          <p className="text-[11px] font-semibold text-[#999] uppercase tracking-widest mb-3">Danger Zone</p>
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="flex items-center gap-2 text-sm font-medium text-[#dc2626] border border-[#fecaca] px-4 py-2 rounded-lg hover:bg-[#fff5f5] transition-colors"
          >
            Delete Employee
          </button>
        </div>

        <ConfirmDialog
          open={confirmDelete}
          title={`Delete ${employee.name}?`}
          description={`This will permanently remove ${employee.name} from the system. All their data will be lost and this cannot be undone.`}
          confirmLabel={deleting ? "Deleting…" : "Yes, Delete"}
          loading={deleting}
          onConfirm={handleDelete}
          onCancel={() => setConfirmDelete(false)}
        />
      </div>
    </Drawer>
  );
}
