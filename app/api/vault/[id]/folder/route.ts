import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { ApiAuthError } from "@/lib/api-auth";
import { requireVaultSession, requireVaultUnlocked } from "@/lib/vault-auth";
import { VAULT_TABLE, VAULT_FOLDERS_TABLE, VAULT_ENTRY_FOLDERS_TABLE } from "@/lib/vault-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Where the caller keeps this entry.
 *
 * Deliberately not part of PATCH /api/vault/[id]. That route is the entry
 * itself and is owner-only, but filing is not a change to the entry - it
 * is a note about where *you* keep it, and somebody who has been granted a
 * credential has every reason to file it and no right to edit it. Keeping
 * the two apart is what lets a grantee organise a shared credential
 * without ever being able to touch it.
 *
 * Body: { folderId: string | null }. null unfiles it.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const supabase = await createClient();
    const actor = await requireVaultSession(supabase);
    await requireVaultUnlocked(supabase, actor.uid);
    const { id } = await params;

    const body = (await req.json()) as { folderId?: string | null };
    const folderId = body.folderId ?? null;

    // Readable by this caller, which under RLS means owned, granted, or
    // visible as an admin. Without this an unknown id would come back as a
    // successful filing of nothing.
    const { data: entry, error: entryErr } = await supabase
      .from(VAULT_TABLE)
      .select("id")
      .eq("id", id)
      .maybeSingle();
    if (entryErr) throw entryErr;
    if (!entry) return NextResponse.json({ error: "Not found" }, { status: 404 });

    if (folderId === null) {
      const { error } = await supabase
        .from(VAULT_ENTRY_FOLDERS_TABLE)
        .delete()
        .eq("entry_id", id)
        .eq("owner_uid", actor.uid);
      if (error) throw error;
      return NextResponse.json({ folderId: null });
    }

    const { data: folder, error: folderErr } = await supabase
      .from(VAULT_FOLDERS_TABLE)
      .select("id")
      .eq("id", folderId)
      .eq("owner_uid", actor.uid)
      .maybeSingle();
    if (folderErr) throw folderErr;
    if (!folder) return NextResponse.json({ error: "Folder not found" }, { status: 404 });

    // Upsert rather than insert: the key is (entry_id, owner_uid), so
    // filing something that is already filed moves it, which is what
    // "move to folder" has to mean.
    const { error } = await supabase
      .from(VAULT_ENTRY_FOLDERS_TABLE)
      .upsert(
        { entry_id: id, folder_id: folderId, owner_uid: actor.uid, filed_at: new Date().toISOString() },
        { onConflict: "entry_id,owner_uid" },
      );
    if (error) throw error;

    return NextResponse.json({ folderId });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[vault:entry:folder]", err);
    return NextResponse.json({ error: "Failed to move entry" }, { status: 500 });
  }
}
