"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { KeyRound, Plus, Search, ShieldCheck, Lock, Users, Share2, Building2, Folder, GripVertical, LifeBuoy, ArrowLeft } from "lucide-react";
import Modal from "@/components/ui/Modal";
import { useAuth } from "@/lib/auth-context";
import Header from "@/components/layout/Header";
import {
  listVaultEntries, createVaultEntry, updateVaultEntry, deleteVaultEntry,
  lockVault, isVaultLockedError,
  listVaultFolders, createVaultFolder, updateVaultFolder, deleteVaultFolder,
  setVaultEntryFolder,
} from "@/lib/db/vault";
import { VAULT_CATEGORIES, folderColor } from "@/lib/vault-types";
import type { VaultCategory, VaultEntryMeta, VaultFolder, VaultFolderColor } from "@/lib/vault-types";
import { logActivity } from "@/lib/activity-log";
import VaultFormDrawer, { type VaultFormValues } from "@/components/vault/VaultFormDrawer";
import VaultDetailDrawer from "@/components/vault/VaultDetailDrawer";
import VaultShareDrawer, { type VaultShareTab } from "@/components/vault/VaultShareDrawer";
import VaultUnlockGate from "@/components/vault/VaultUnlockGate";
import VaultFolderRail, { type VaultFolderView } from "@/components/vault/VaultFolderRail";
import { useConfirm } from "@/lib/confirm";
import LiveIndicator from "@/components/ui/LiveIndicator";
import { useLiveRefresh } from "@/lib/use-live-refresh";

const CATEGORY_STYLES: Record<VaultCategory, { bg: string; text: string }> = {
  infrastructure: { bg: "bg-[#eff6ff]", text: "text-[#1d4ed8]" },
  hosting:        { bg: "bg-[#f0fdf4]", text: "text-[#16a34a]" },
  software:       { bg: "bg-[#faf5ff]", text: "text-[#7e22ce]" },
  email:          { bg: "bg-[#fffbeb]", text: "text-[#b45309]" },
  domain:         { bg: "bg-[#ecfeff]", text: "text-[#0e7490]" },
  financial:      { bg: "bg-[#fef2f2]", text: "text-[#b91c1c]" },
  social:         { bg: "bg-[#fdf2f8]", text: "text-[#be185d]" },
  networking:     { bg: "bg-[#f5f3ff]", text: "text-[#6d28d9]" },
  other:          { bg: "bg-[#f5f5f5]", text: "text-[#666]"    },
};

function categoryLabel(c: VaultCategory): string {
  return VAULT_CATEGORIES.find((x) => x.value === c)?.label ?? "Other";
}

export default function VaultPage() {
  const [unlocked, setUnlocked] = useState(false);
  const [entries, setEntries] = useState<VaultEntryMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | VaultCategory>("all");

  const [folders, setFolders] = useState<VaultFolder[]>([]);
  const [view, setView] = useState<VaultFolderView>("all");
  const confirm = useConfirm();

  const [showAdd, setShowAdd] = useState(false);
  const [editingEntry, setEditingEntry] = useState<VaultEntryMeta | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<VaultEntryMeta | null>(null);
  const [sharingEntry, setSharingEntry] = useState<VaultEntryMeta | null>(null);
  const [sharingTab, setSharingTab] = useState<VaultShareTab>("team");
  // An administrator opening someone else's vault on purpose (they left,
  // or are away): logged on the server every time.
  const { authUser } = useAuth();
  const isAdmin = authUser?.isAdmin ?? false;
  const [recovering, setRecovering] = useState<{ uid: string; name: string } | null>(null);
  const [owners, setOwners] = useState<Array<{ uid: string; name: string; entries: number }> | null>(null);
  const [pickingOwner, setPickingOwner] = useState(false);

  // `silent` keeps a background refresh from throwing the whole list back
  // into its spinner every minute.
  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      // Together, because a rail whose counts disagree with the list it is
      // filtering is worse than no counts at all.
      const [nextEntries, nextFolders] = await Promise.all([
        recovering
          ? fetch(`/api/vault?recover=${encodeURIComponent(recovering.uid)}`, { cache: "no-store" }).then(async (r) => {
              const b = await r.json().catch(() => ({}));
              if (!r.ok) throw new Error(b.error ?? "Couldn't open that vault");
              return b.entries as VaultEntryMeta[];
            })
          : listVaultEntries(),
        listVaultFolders(),
      ]);
      setEntries(nextEntries);
      setFolders(nextFolders);
    } catch (err) {
      if (isVaultLockedError(err)) { setUnlocked(false); return; }
      setError(err instanceof Error ? err.message : "Failed to load vault");
    } finally {
      setLoading(false);
    }
  }, [recovering]);

  /**
   * Ask again, on a minute's beat and whenever the tab comes back.
   *
   * This page used to load exactly once, when you unlocked it, and then
   * never again. Somebody sharing a credential with you while your Vault
   * tab sat open meant you did not see it - not until you reloaded the
   * page or re-unlocked, neither of which you would think to do, because
   * nothing on screen suggested the list could be out of date. That is
   * how a working share gets reported as a broken one.
   *
   * Cheap: our own Postgres, a dozen rows, metadata only - no ciphertext
   * is read and nothing is decrypted, so this is nothing like the portal
   * pages that have to be careful about their cadence.
   *
   * A poll that comes back 423 means the vault auto-locked while the tab
   * sat there. load() drops you on the unlock gate, which is the correct
   * thing for a vault to do and used to wait until you clicked something.
   */
  const liveState = useLiveRefresh({
    intervalMs: 60_000,
    onRefresh: async () => { if (unlocked) await load(true); },
  });

  // Deferred by a microtask: load() sets state, and the React Compiler
  // lint treats a synchronous setState in an effect body as an error.
  useEffect(() => {
    if (!unlocked) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void load(); });
    return () => { cancelled = true; };
  }, [unlocked, load]);

  async function handleLock() {
    await lockVault().catch(() => {});
    setUnlocked(false);
    setEntries([]);
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      const matchesSearch =
        !q ||
        e.name.toLowerCase().includes(q) ||
        (e.accountId ?? "").toLowerCase().includes(q) ||
        (e.email ?? "").toLowerCase().includes(q) ||
        (e.website ?? "").toLowerCase().includes(q) ||
        (e.customerName ?? "").toLowerCase().includes(q) ||
        e.pointsOfContact.some((p) => p.toLowerCase().includes(q));
      const matchesCategory = categoryFilter === "all" || e.category === categoryFilter;
      const matchesView =
        view === "all" ? true :
        view === "shared" ? e.isSharedWithMe :
        view === "unfiled" ? !e.folderId :
        e.folderId === view;
      return matchesSearch && matchesCategory && matchesView;
    });
  }, [entries, search, categoryFilter, view]);

  // Counts come off the whole list, never off `filtered` - a rail that
  // recounted itself against the current search would make every number
  // move as you type and tell you nothing about where things are.
  const counts = useMemo(
    () => ({
      all: entries.length,
      shared: entries.filter((e) => e.isSharedWithMe).length,
      unfiled: entries.filter((e) => !e.folderId).length,
    }),
    [entries],
  );

  const folderById = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  /**
   * The automatic folders: one per category actually in use.
   *
   * Derived every render from the entries rather than stored, so there is
   * nothing to create, nothing to migrate, and nothing that can drift out
   * of step with the credentials it claims to describe. A credential saved
   * as "Hosting" is in the Hosting folder before the drawer has closed.
   *
   * Counted off the whole list for the same reason the folder counts are:
   * numbers that moved as you typed in the search box would tell you
   * nothing about where anything lives.
   */
  const categories = useMemo(() => {
    const n = new Map<string, number>();
    for (const e of entries) n.set(e.category, (n.get(e.category) ?? 0) + 1);
    return VAULT_CATEGORIES
      .filter((c) => n.has(c.value))
      .map((c) => ({
        value: c.value as string,
        label: c.label,
        count: n.get(c.value) ?? 0,
        bg: CATEGORY_STYLES[c.value].bg,
        text: CATEGORY_STYLES[c.value].text,
      }));
  }, [entries]);

  // ── Folder actions ──────────────────────────────────────────────────────

  async function handleCreateFolder(name: string, color: VaultFolderColor) {
    const folder = await createVaultFolder({ name, color });
    setFolders((prev) => [...prev, folder]);
    setView(folder.id);
  }

  async function handleRenameFolder(id: string, name: string, color: VaultFolderColor) {
    const folder = await updateVaultFolder(id, { name, color });
    setFolders((prev) => prev.map((f) => (f.id === folder.id ? folder : f)));
  }

  async function handleDeleteFolder(folder: VaultFolder) {
    const inside = folder.entryCount;
    const ok = await confirm({
      title: `Delete "${folder.name}"?`,
      description: inside
        ? `The ${inside} credential${inside === 1 ? "" : "s"} in this folder will go back to Unfiled. Nothing is deleted.`
        : "This folder is empty.",
      confirmLabel: "Delete folder",
      variant: "danger",
    });
    if (!ok) return;

    await deleteVaultFolder(folder.id);
    setFolders((prev) => prev.filter((f) => f.id !== folder.id));
    // The entries are still there, they are just unfiled now.
    setEntries((prev) => prev.map((e) => (e.folderId === folder.id ? { ...e, folderId: null } : e)));
    setView((v) => (v === folder.id ? "all" : v));
    logActivity({
      category: "access",
      action: "Vault folder deleted",
      detail: `"${folder.name}" was removed from the vault. Its credentials were kept.`,
    });
  }

  /**
   * File an entry, optimistically.
   *
   * Moved in the UI first and put back if the server disagrees: this is a
   * drag-and-drop, and a row that stays where it was for a round trip
   * reads as a drop that missed.
   */
  async function moveEntry(entryId: string, folderId: string | null) {
    const before = entries.find((e) => e.id === entryId)?.folderId ?? null;
    if (before === folderId) return;

    const applyCounts = (from: string | null, to: string | null) =>
      setFolders((prev) =>
        prev.map((f) =>
          f.id === from ? { ...f, entryCount: Math.max(0, f.entryCount - 1) }
          : f.id === to ? { ...f, entryCount: f.entryCount + 1 }
          : f,
        ),
      );

    setEntries((prev) => prev.map((e) => (e.id === entryId ? { ...e, folderId } : e)));
    setSelectedEntry((prev) => (prev?.id === entryId ? { ...prev, folderId } : prev));
    applyCounts(before, folderId);

    try {
      await setVaultEntryFolder(entryId, folderId);
    } catch (err) {
      setEntries((prev) => prev.map((e) => (e.id === entryId ? { ...e, folderId: before } : e)));
      setSelectedEntry((prev) => (prev?.id === entryId ? { ...prev, folderId: before } : prev));
      applyCounts(folderId, before);
      setError(err instanceof Error ? err.message : "Could not move that credential");
    }
  }

  async function handleCreate(data: VaultFormValues) {
    const entry = await createVaultEntry({
      name: data.name.trim(),
      category: data.category,
      accountId: data.accountId.trim() || undefined,
      email: data.email.trim() || undefined,
      password: data.password,
      pin: data.pin || undefined,
      website: data.website.trim() || undefined,
      phoneNumbers: data.phoneNumbers.map((p) => p.trim()).filter(Boolean),
      pointsOfContact: data.pointsOfContact.map((p) => p.trim()).filter(Boolean),
      customerId: data.customerId || undefined,
      customerName: data.customerName || undefined,
      notes: data.notes.trim() || undefined,
      tags: data.tags.split(",").map((t) => t.trim()).filter(Boolean),
    });
    setEntries((prev) => [...prev, entry].sort((a, b) => a.name.localeCompare(b.name)));
    logActivity({ category: "access", action: "Vault entry added", detail: `"${entry.name}" was added to the password vault.` });

    // Added while looking at a folder, so that is where it belongs. Saves
    // the move that otherwise follows every single create.
    if (folderById.has(view)) await moveEntry(entry.id, view);
  }

  async function handleUpdate(data: VaultFormValues) {
    if (!editingEntry) return;
    const updated = await updateVaultEntry(editingEntry.id, {
      name: data.name.trim(),
      category: data.category,
      accountId: data.accountId.trim() || undefined,
      email: data.email.trim() || undefined,
      password: data.password || undefined,
      pin: data.pin || undefined,
      website: data.website.trim() || undefined,
      phoneNumbers: data.phoneNumbers.map((p) => p.trim()).filter(Boolean),
      pointsOfContact: data.pointsOfContact.map((p) => p.trim()).filter(Boolean),
      customerId: data.customerId || null,
      customerName: data.customerName || null,
      notes: data.notes.trim() || undefined,
      tags: data.tags.split(",").map((t) => t.trim()).filter(Boolean),
    });
    setEntries((prev) => prev.map((e) => (e.id === updated.id ? { ...updated, shareCount: e.shareCount } : e)).sort((a, b) => a.name.localeCompare(b.name)));
    setSelectedEntry((prev) => (prev?.id === updated.id ? { ...updated, shareCount: prev.shareCount } : prev));
    logActivity({ category: "access", action: "Vault entry updated", detail: `"${updated.name}" was updated in the password vault.` });
  }

  async function handleDelete(entry: VaultEntryMeta) {
    await deleteVaultEntry(entry.id);
    setEntries((prev) => prev.filter((e) => e.id !== entry.id));
    logActivity({ category: "access", action: "Vault entry deleted", detail: `"${entry.name}" was removed from the password vault.` });
  }

  if (!unlocked) {
    return (
      <div>
        <Header title="Password Vault" subtitle="Company credential storage" />
        <VaultUnlockGate onUnlocked={() => setUnlocked(true)} />
      </div>
    );
  }

  return (
    <div>
      <Header
        title="Password Vault"
        subtitle={`${entries.length} stored credential${entries.length === 1 ? "" : "s"} · encrypted at rest`}
        actions={
          <div className="flex items-center gap-2">
            <LiveIndicator state={liveState} />
            <button
              onClick={handleLock}
              className="btn btn-secondary btn-sm"
              data-tip="Lock your vault for this session"
            >
              <Lock className="w-3.5 h-3.5" />
              Lock
            </button>
            {isAdmin && !recovering && (
              <button
                onClick={() => {
                  setPickingOwner(true);
                  fetch("/api/vault?owners=1", { cache: "no-store" })
                    .then((r) => r.json())
                    .then((b) => setOwners(b.owners ?? []))
                    .catch(() => setOwners([]));
                }}
                className="btn btn-secondary btn-sm"
                data-tip="Open someone else's vault, for when they leave or are away. Every opening is logged."
              >
                <LifeBuoy className="w-3.5 h-3.5" />
                Recover a vault
              </button>
            )}
            <button
              onClick={() => setShowAdd(true)}
              className="btn btn-primary"
            >
              <Plus className="w-4 h-4" />
              Add Key
            </button>
          </div>
        }
      />

      {recovering ? (
        <div className="card flex items-center gap-3 px-4 py-3 mb-4 border-brand/40 bg-brand-tint">
          <LifeBuoy className="w-4 h-4 text-brand-strong shrink-0" />
          <p className="text-[13px] text-fg flex-1 min-w-0">
            You&rsquo;re viewing <span className="font-semibold">{recovering.name}</span>&rsquo;s vault to recover it. This opening has been logged.
          </p>
          <button className="btn btn-secondary btn-sm" onClick={() => setRecovering(null)}>
            <ArrowLeft className="w-3.5 h-3.5" /> Back to my vault
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2 mb-4 text-[11px] text-fg-subtle">
          <ShieldCheck className="w-3.5 h-3.5 text-ink-green" />
          Encrypted at rest. Each entry is visible only to its owner and anyone it&rsquo;s been shared with.
        </div>
      )}

      {pickingOwner && (
        <Modal
          onClose={() => setPickingOwner(false)}
          title="Recover a vault"
          subtitle="Open someone's entries, for when they leave or are away. Each opening is written to the vault's audit log."
          icon={<LifeBuoy className="w-4 h-4" />}
        >
          {owners === null ? (
            <p className="text-[13px] text-fg-muted">Loading…</p>
          ) : owners.length === 0 ? (
            <p className="text-[13px] text-fg-muted">Nobody else has saved anything in the vault.</p>
          ) : (
            <ul className="divide-y divide-line">
              {owners.map((o) => (
                <li key={o.uid}>
                  <button
                    className="w-full flex items-center justify-between gap-3 py-2.5 text-left hover:bg-surface-2 px-2 rounded-lg"
                    onClick={() => { setPickingOwner(false); setRecovering({ uid: o.uid, name: o.name }); }}
                  >
                    <span className="text-[13px] font-medium text-fg">{o.name}</span>
                    <span className="text-[12px] text-fg-muted tabular-nums">{o.entries} entr{o.entries === 1 ? "y" : "ies"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}

      {/* The rail is a sidebar once there is room for one, and a
          horizontally scrolling strip of the same rows before that. Two
          renderings rather than a sidebar that collapses, because a
          220px column beside a five-column table is unreadable on a
          phone and a drawer for something you switch this often is a
          click too many. */}
      <div className="lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-6">
        <aside className="hidden lg:block">
          <div className="sticky top-4">
            <VaultFolderRail
              folders={folders}
              view={view}
              onView={setView}
              categories={categories}
              category={categoryFilter}
              onCategory={(c) => setCategoryFilter(c as "all" | VaultCategory)}
              counts={counts}
              onCreate={handleCreateFolder}
              onRename={handleRenameFolder}
              onDelete={handleDeleteFolder}
              onDropEntry={(entryId, folderId) => void moveEntry(entryId, folderId)}
            />
          </div>
        </aside>

        <div className="min-w-0">
      <div className="lg:hidden -mx-1 px-1 mb-4 overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden">
        <div className="flex items-center gap-1.5 w-max">
          {[
            { key: "all" as const, label: "All", n: counts.all },
            ...(counts.shared > 0 ? [{ key: "shared" as const, label: "Shared with me", n: counts.shared }] : []),
            { key: "unfiled" as const, label: "Unfiled", n: counts.unfiled },
            ...folders.map((f) => ({ key: f.id, label: f.name, n: f.entryCount })),
          ].map((t) => (
            <button
              key={t.key}
              onClick={() => setView(t.key)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium border whitespace-nowrap transition-colors ${
                view === t.key
                  ? "border-[#0070f3] text-[#0070f3] bg-[#eff6ff]"
                  : "border-[#eaeaea] text-[#666] hover:bg-[#fafafa]"
              }`}
            >
              {t.label}
              <span className="text-[11px] tabular-nums opacity-70">{t.n}</span>
            </button>
          ))}
        </div>
      </div>

      {categories.length > 1 && (
        <div className="lg:hidden -mx-1 px-1 mb-4 overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden">
          <div className="flex items-center gap-1.5 w-max">
            <span className="text-[11px] font-semibold text-[#bbb] uppercase tracking-widest pr-1 shrink-0">
              Type
            </span>
            {categories.map((c) => {
              const on = categoryFilter === c.value;
              return (
                <button
                  key={c.value}
                  onClick={() => setCategoryFilter((on ? "all" : c.value) as "all" | VaultCategory)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium border whitespace-nowrap transition-colors ${
                    on ? "border-[#0070f3] text-[#0070f3] bg-[#eff6ff]" : "border-[#eaeaea] text-[#666] hover:bg-[#fafafa]"
                  }`}
                >
                  {c.label}
                  <span className="text-[11px] tabular-nums opacity-70">{c.count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="relative flex-1 min-w-52 max-w-sm">
          <Search className="w-4 h-4 text-[#bbb] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            className="input pl-9 pr-3 focus:outline-none"
            placeholder="Search by name, ID, email, website, company..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between border border-[#fecdd3] bg-[#fef2f2] text-[#b91c1c] text-sm rounded-lg px-4 py-3 mb-4">
          <span>{error}</span>
          <button onClick={() => void load()} className="text-[12.5px] font-medium underline">Retry</button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <div className="w-5 h-5 border-2 border-[#0a0a0a] border-t-transparent rounded-full animate-spin" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center text-center border border-dashed border-[#eaeaea] rounded-xl py-20">
          <KeyRound className="w-8 h-8 text-[#ccc] mb-3" />
          <p className="text-sm font-medium text-[#0a0a0a]">
            {entries.length === 0
              ? "No credentials stored yet"
              : folderById.has(view)
                ? `Nothing in ${folderById.get(view)!.name} yet`
                : categoryFilter !== "all"
                  ? `No ${categoryLabel(categoryFilter).toLowerCase()} credentials here`
                  : "No matches"}
          </p>
          <p className="text-[12.5px] text-[#999] mt-1">
            {entries.length === 0
              ? "Add your first company credential to get started."
              : folderById.has(view)
                ? "Drag a credential onto this folder, or move it from its own page."
                : "Try a different search or category."}
          </p>
        </div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-160 text-sm">
            <thead>
              <tr className="border-b border-[#eaeaea] bg-[#fafafa] text-left">
                <th className="px-4 py-2.5 text-[11px] font-semibold text-[#999] uppercase tracking-wider">Name</th>
                <th className="px-4 py-2.5 text-[11px] font-semibold text-[#999] uppercase tracking-wider">ID / Email</th>
                <th className="px-4 py-2.5 text-[11px] font-semibold text-[#999] uppercase tracking-wider">Company</th>
                <th className="px-4 py-2.5 text-[11px] font-semibold text-[#999] uppercase tracking-wider">Access</th>
                <th className="px-4 py-2.5 text-[11px] font-semibold text-[#999] uppercase tracking-wider">Updated</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry) => {
                const cat = CATEGORY_STYLES[entry.category];
                const f = entry.folderId ? folderById.get(entry.folderId) : undefined;
                const folder = f ? { ...f, tone: folderColor(f.color) } : undefined;
                return (
                  <tr
                    key={entry.id}
                    onClick={() => setSelectedEntry(entry)}
                    draggable
                    onDragStart={(e) => {
                      // A private type, so this can only be dropped on the
                      // rail and never pasted into a text field as a uuid.
                      e.dataTransfer.setData("text/vault-entry", entry.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    className="group border-b border-[#f5f5f5] last:border-0 hover:bg-[#fafafa] cursor-pointer transition-colors"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-start gap-1.5">
                        <GripVertical className="w-3.5 h-3.5 text-[#ddd] mt-0.5 shrink-0 hidden lg:block lg:opacity-0 lg:group-hover:opacity-100 transition-opacity" />
                        <div className="min-w-0">
                          <p className="font-medium text-[#0a0a0a]">{entry.name}</p>
                          <div className="flex flex-wrap items-center gap-1 mt-1">
                            <span className={`inline-block text-[11px] font-medium px-1.5 py-0.5 rounded ${cat.bg} ${cat.text}`}>
                              {categoryLabel(entry.category)}
                            </span>
                            {/* Only outside that folder's own view, where
                                it would just repeat the rail. */}
                            {folder && view !== folder.id && (
                              <span className={`inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded ${folder.tone.bg} ${folder.tone.text}`}>
                                <Folder className="w-2.5 h-2.5" />
                                {folder.name}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[#666]">
                      {entry.accountId || entry.email || <span className="text-[#ccc]">-</span>}
                    </td>
                    <td className="px-4 py-3 text-[#666]">
                      {entry.customerName ? (
                        <span className="flex items-center gap-1.5">
                          <Building2 className="w-3.5 h-3.5 text-[#bbb]" />
                          <span className="truncate max-w-40">{entry.customerName}</span>
                        </span>
                      ) : (
                        <span className="text-[#ccc]">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[#666]">
                      {entry.isOwner ? (
                        entry.shareCount ? (
                          <span className="flex items-center gap-1.5 text-[12.5px]">
                            <Users className="w-3.5 h-3.5 text-[#bbb]" />
                            Shared ({entry.shareCount})
                          </span>
                        ) : (
                          <span className="text-[12.5px] text-[#bbb]">Only you</span>
                        )
                      ) : (
                        <span className="flex items-center gap-1.5 text-[12.5px]">
                          <Share2 className="w-3.5 h-3.5 text-[#bbb]" />
                          {entry.isAdminView ? entry.ownerName || "Another employee" : `Shared by ${entry.ownerName || "owner"}`}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[#999] text-[12.5px]">{new Date(entry.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
        </div>
      </div>

      <VaultFormDrawer open={showAdd} onClose={() => setShowAdd(false)} onSave={handleCreate} />

      <VaultFormDrawer
        open={!!editingEntry}
        onClose={() => setEditingEntry(null)}
        entry={editingEntry ?? undefined}
        onSave={handleUpdate}
      />

      <VaultDetailDrawer
        open={!!selectedEntry}
        entry={selectedEntry}
        onClose={() => setSelectedEntry(null)}
        onEdit={(entry) => { setSelectedEntry(null); setEditingEntry(entry); }}
        onDelete={handleDelete}
        onManageAccess={(entry, tab) => { setSelectedEntry(null); setSharingTab(tab ?? "team"); setSharingEntry(entry); }}
        folders={folders}
        onMove={(entryId, folderId) => void moveEntry(entryId, folderId)}
      />

      <VaultShareDrawer
        open={!!sharingEntry}
        entry={sharingEntry}
        onClose={() => setSharingEntry(null)}
        initialTab={sharingTab}
      />
    </div>
  );
}
