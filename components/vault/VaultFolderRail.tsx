"use client";

import { useState } from "react";
import {
  Folder, FolderPlus, Inbox, KeyRound, Pencil, Trash2, Check, X, Share2, Tag,
} from "lucide-react";
import { VAULT_FOLDER_COLORS, folderColor } from "@/lib/vault-types";
import type { VaultFolder, VaultFolderColor } from "@/lib/vault-types";

/**
 * The folder rail.
 *
 * Folders here are a filing system, not a permission: putting a credential
 * in one gives nobody access to it and taking it out takes none away. That
 * is worth keeping in mind while reading this, because a left-hand list of
 * folders in a password manager usually does mean a shared vault, and this
 * one deliberately does not. Sharing stays where it was, on the entry.
 *
 * Three fixed views sit above the folders: everything, the credentials
 * other people have shared with you, and the ones you have not filed yet.
 * "Unfiled" is the one that makes the rail usable on day one - without it
 * a new folder would look like it had swallowed the list.
 *
 * Below them, two groups that work differently from each other.
 *
 *   By type: a folder per category, derived rather than stored. Every
 *   credential already has a category, so these need no setting up, can
 *   never go stale, and a new entry appears in the right one the moment
 *   it is saved. Nothing to create and nothing to maintain - which is
 *   also why they cannot be renamed or recoloured. Only the categories
 *   actually in use are listed, so this is not nine rows of mostly zero.
 *
 *   Folders: the ones somebody made. Stored, editable, draggable.
 *
 * They are separate filters rather than one list, so "the Email ones in
 * my Clients folder" is a thing you can ask for. A single list of both
 * would have made them mutually exclusive for no reason.
 */

export type VaultFolderView = "all" | "shared" | "unfiled" | string;

export interface RailCategory {
  value: string;
  label: string;
  count: number;
  bg: string;
  text: string;
}

interface Props {
  folders: VaultFolder[];
  view: VaultFolderView;
  onView: (view: VaultFolderView) => void;
  /** Derived from the entries' own categories; only ones in use. */
  categories: RailCategory[];
  /** "all", or a category value. */
  category: string;
  onCategory: (category: string) => void;
  counts: { all: number; shared: number; unfiled: number };
  onCreate: (name: string, color: VaultFolderColor) => Promise<void>;
  onRename: (id: string, name: string, color: VaultFolderColor) => Promise<void>;
  onDelete: (folder: VaultFolder) => Promise<void>;
  /** Dropping an entry onto a folder files it there. */
  onDropEntry?: (entryId: string, folderId: string | null) => void;
}

function Count({ n, on }: { n: number; on: boolean }) {
  return (
    <span className={`text-[11px] tabular-nums shrink-0 ${on ? "text-[#0a0a0a]" : "text-[#bbb]"}`}>
      {n}
    </span>
  );
}

export default function VaultFolderRail({
  folders, view, onView, categories, category, onCategory,
  counts, onCreate, onRename, onDelete, onDropEntry,
}: Props) {
  const [adding, setAdding] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftColor, setDraftColor] = useState<VaultFolderColor>("slate");
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  function resetDraft() {
    setAdding(false);
    setEditing(null);
    setDraftName("");
    setDraftColor("slate");
    setError(null);
  }

  async function submitNew() {
    const name = draftName.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(name, draftColor);
      resetDraft();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create folder");
    } finally {
      setBusy(false);
    }
  }

  async function submitRename(f: VaultFolder) {
    const name = draftName.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      await onRename(f.id, name, draftColor);
      resetDraft();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename folder");
    } finally {
      setBusy(false);
    }
  }

  const colorPicker = (
    <div className="flex items-center gap-1 mt-1.5">
      {VAULT_FOLDER_COLORS.map((c) => (
        <button
          key={c.value}
          type="button"
          onClick={() => setDraftColor(c.value)}
          title={c.label}
          aria-label={c.label}
          aria-pressed={draftColor === c.value}
          className={`w-4 h-4 rounded-full ${c.dot} transition-transform ${
            draftColor === c.value ? "ring-2 ring-offset-1 ring-[#0a0a0a] scale-110" : "hover:scale-110"
          }`}
        />
      ))}
    </div>
  );

  const rowBase =
    "w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-sm transition-colors text-left";

  function fixedRow(
    key: VaultFolderView,
    label: string,
    Icon: React.ElementType,
    n: number,
    droppable = false,
  ) {
    const on = view === key;
    const armed = dropTarget === key;
    return (
      <button
        onClick={() => onView(key)}
        onDragOver={droppable && onDropEntry ? (e) => { e.preventDefault(); setDropTarget(key); } : undefined}
        onDragLeave={droppable ? () => setDropTarget(null) : undefined}
        onDrop={
          droppable && onDropEntry
            ? (e) => {
                e.preventDefault();
                setDropTarget(null);
                const id = e.dataTransfer.getData("text/vault-entry");
                if (id) onDropEntry(id, null);
              }
            : undefined
        }
        className={`${rowBase} ${
          on ? "bg-[#f0f0f0] text-[#0a0a0a] font-medium" : "text-[#666] hover:bg-[#fafafa]"
        } ${armed ? "ring-2 ring-[#0070f3]" : ""}`}
      >
        <Icon className="w-3.5 h-3.5 shrink-0 text-[#999]" />
        <span className="flex-1 truncate">{label}</span>
        <Count n={n} on={on} />
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-0.5">
      {fixedRow("all", "All credentials", KeyRound, counts.all)}
      {counts.shared > 0 && fixedRow("shared", "Shared with me", Share2, counts.shared)}
      {fixedRow("unfiled", "Unfiled", Inbox, counts.unfiled, true)}

      {categories.length > 1 && (
        <>
          <div className="flex items-center justify-between px-2.5 pt-3 pb-1">
            <p className="text-[11px] font-semibold text-[#bbb] uppercase tracking-widest">By type</p>
            {category !== "all" && (
              <button
                onClick={() => onCategory("all")}
                className="text-[11px] font-medium text-[#0070f3] hover:underline"
              >
                Clear
              </button>
            )}
          </div>
          {categories.map((c) => {
            const on = category === c.value;
            return (
              <button
                key={c.value}
                // Clicking the active one clears it, so a type is a filter
                // you can take off without hunting for the way back.
                onClick={() => onCategory(on ? "all" : c.value)}
                aria-pressed={on}
                className={`${rowBase} ${
                  on ? "bg-[#f0f0f0] text-[#0a0a0a] font-medium" : "text-[#666] hover:bg-[#fafafa]"
                }`}
              >
                <Tag className={`w-3.5 h-3.5 shrink-0 ${c.text}`} />
                <span className="flex-1 truncate">{c.label}</span>
                <Count n={c.count} on={on} />
              </button>
            );
          })}
        </>
      )}

      <div className="flex items-center justify-between px-2.5 pt-3 pb-1">
        <p className="text-[11px] font-semibold text-[#bbb] uppercase tracking-widest">Folders</p>
        <button
          onClick={() => { resetDraft(); setAdding(true); }}
          title="New folder"
          aria-label="New folder"
          className="text-[#999] hover:text-[#0a0a0a] transition-colors p-0.5 rounded"
        >
          <FolderPlus className="w-3.5 h-3.5" />
        </button>
      </div>

      {folders.length === 0 && !adding && (
        <p className="px-2.5 pb-1 text-[12.5px] text-[#bbb] leading-relaxed">
          No folders yet. Make one and drag credentials into it.
        </p>
      )}

      {folders.map((f) => {
        const tone = folderColor(f.color);
        const on = view === f.id;
        const armed = dropTarget === f.id;

        if (editing === f.id) {
          return (
            <div key={f.id} className="px-2.5 py-2 rounded-lg bg-[#fafafa]">
              <input
                autoFocus
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitRename(f);
                  if (e.key === "Escape") resetDraft();
                }}
                maxLength={60}
                className="w-full text-sm border border-[#eaeaea] rounded-lg px-2 py-1 outline-none focus:border-[#0070f3] bg-white text-[#0a0a0a]"
              />
              {colorPicker}
              <div className="flex items-center gap-1 mt-2">
                <button
                  onClick={() => void submitRename(f)}
                  disabled={busy || !draftName.trim()}
                  className="flex items-center gap-1 text-[12.5px] font-medium text-[#0070f3] hover:underline disabled:opacity-50"
                >
                  <Check className="w-3 h-3" /> Save
                </button>
                <button onClick={resetDraft} className="flex items-center gap-1 text-[12.5px] text-[#999] hover:text-[#666] ml-2">
                  <X className="w-3 h-3" /> Cancel
                </button>
              </div>
            </div>
          );
        }

        return (
          <div
            key={f.id}
            onDragOver={onDropEntry ? (e) => { e.preventDefault(); setDropTarget(f.id); } : undefined}
            onDragLeave={() => setDropTarget(null)}
            onDrop={
              onDropEntry
                ? (e) => {
                    e.preventDefault();
                    setDropTarget(null);
                    const id = e.dataTransfer.getData("text/vault-entry");
                    if (id) onDropEntry(id, f.id);
                  }
                : undefined
            }
            className={`group flex items-center rounded-lg ${
              on ? "bg-[#f0f0f0]" : "hover:bg-[#fafafa]"
            } ${armed ? "ring-2 ring-[#0070f3]" : ""}`}
          >
            <button onClick={() => onView(f.id)} className={`${rowBase} min-w-0`}>
              <Folder className={`w-3.5 h-3.5 shrink-0 ${tone.text}`} />
              <span className={`flex-1 truncate ${on ? "text-[#0a0a0a] font-medium" : "text-[#666]"}`}>
                {f.name}
              </span>
              <Count n={f.entryCount} on={on} />
            </button>
            {/* Shown on hover on a pointer, always on touch - where there is
                no hover and an invisible control is simply gone. */}
            <div className="flex items-center gap-0.5 pr-1.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity shrink-0">
              <button
                onClick={() => { setEditing(f.id); setAdding(false); setDraftName(f.name); setDraftColor(f.color); setError(null); }}
                title={`Rename ${f.name}`}
                aria-label={`Rename ${f.name}`}
                className="p-1 rounded text-[#999] hover:text-[#0a0a0a] hover:bg-white transition-colors"
              >
                <Pencil className="w-3 h-3" />
              </button>
              <button
                onClick={() => void onDelete(f)}
                title={`Delete ${f.name}`}
                aria-label={`Delete ${f.name}`}
                className="p-1 rounded text-[#999] hover:text-[#b91c1c] hover:bg-white transition-colors"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>
        );
      })}

      {adding && (
        <div className="px-2.5 py-2 rounded-lg bg-[#fafafa]">
          <input
            autoFocus
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submitNew();
              if (e.key === "Escape") resetDraft();
            }}
            placeholder="Folder name"
            maxLength={60}
            className="w-full text-sm border border-[#eaeaea] rounded-lg px-2 py-1 outline-none focus:border-[#0070f3] bg-white text-[#0a0a0a]"
          />
          {colorPicker}
          <div className="flex items-center gap-1 mt-2">
            <button
              onClick={() => void submitNew()}
              disabled={busy || !draftName.trim()}
              className="flex items-center gap-1 text-[12.5px] font-medium text-[#0070f3] hover:underline disabled:opacity-50"
            >
              <Check className="w-3 h-3" /> Create
            </button>
            <button onClick={resetDraft} className="flex items-center gap-1 text-[12.5px] text-[#999] hover:text-[#666] ml-2">
              <X className="w-3 h-3" /> Cancel
            </button>
          </div>
        </div>
      )}

      {error && <p className="px-2.5 py-1 text-[12.5px] text-[#b91c1c]">{error}</p>}
    </div>
  );
}
