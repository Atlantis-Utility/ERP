import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { ApiAuthError } from "@/lib/api-auth";
import { requireVaultSession, requireVaultUnlocked } from "@/lib/vault-auth";
import { VAULT_FOLDERS_TABLE, VAULT_ENTRY_FOLDERS_TABLE, toVaultFolder } from "@/lib/vault-server";
import { VAULT_FOLDER_COLORS } from "@/lib/vault-types";
import type { VaultFolderUpdateInput } from "@/lib/vault-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_NAME = 60;
const COLORS = new Set(VAULT_FOLDER_COLORS.map((c) => c.value));

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const supabase = await createClient();
    const actor = await requireVaultSession(supabase);
    await requireVaultUnlocked(supabase, actor.uid);
    const { id } = await params;

    const body = (await req.json()) as VaultFolderUpdateInput;
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };

    if (body.name !== undefined) {
      const name = body.name.trim();
      if (!name) return NextResponse.json({ error: "Folder name is required" }, { status: 400 });
      if (name.length > MAX_NAME) {
        return NextResponse.json({ error: `Folder names are limited to ${MAX_NAME} characters` }, { status: 400 });
      }
      patch.name = name;
    }
    if (body.color !== undefined) {
      if (!COLORS.has(body.color as never)) return NextResponse.json({ error: "Unknown colour" }, { status: 400 });
      patch.color = body.color;
    }
    if (body.sortOrder !== undefined) patch.sort_order = body.sortOrder;

    // owner_uid is on the filter as well as in the RLS policy. The policy is
    // what enforces it; this makes a mismatch a clean 404 rather than an
    // update that silently matches zero rows.
    const { data, error } = await supabase
      .from(VAULT_FOLDERS_TABLE)
      .update(patch)
      .eq("id", id)
      .eq("owner_uid", actor.uid)
      .select("*")
      .maybeSingle();

    if (error?.code === "23505") {
      return NextResponse.json({ error: `You already have a folder called "${patch.name}"` }, { status: 409 });
    }
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Folder not found" }, { status: 404 });

    const { count } = await supabase
      .from(VAULT_ENTRY_FOLDERS_TABLE)
      .select("entry_id", { count: "exact", head: true })
      .eq("folder_id", id)
      .eq("owner_uid", actor.uid);

    return NextResponse.json({ folder: { ...toVaultFolder(data), entryCount: count ?? 0 } });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[vault:folders:update]", err);
    return NextResponse.json({ error: "Failed to update folder" }, { status: 500 });
  }
}

/**
 * Delete a folder. Never the credentials in it.
 *
 * The cascade on vault_entry_folders drops this person's filings and stops
 * there: vault_entries is not touched, and anything that was in here is
 * simply unfiled again. Worth being explicit about, because "delete the
 * folder" is exactly the kind of button somebody presses expecting it to
 * tidy up, and losing a password to a tidy-up would be unforgivable.
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const supabase = await createClient();
    const actor = await requireVaultSession(supabase);
    await requireVaultUnlocked(supabase, actor.uid);
    const { id } = await params;

    const { data: folder, error: findErr } = await supabase
      .from(VAULT_FOLDERS_TABLE)
      .select("id")
      .eq("id", id)
      .eq("owner_uid", actor.uid)
      .maybeSingle();
    if (findErr) throw findErr;
    if (!folder) return NextResponse.json({ error: "Folder not found" }, { status: 404 });

    const { count: unfiled } = await supabase
      .from(VAULT_ENTRY_FOLDERS_TABLE)
      .select("entry_id", { count: "exact", head: true })
      .eq("folder_id", id)
      .eq("owner_uid", actor.uid);

    const { error } = await supabase
      .from(VAULT_FOLDERS_TABLE)
      .delete()
      .eq("id", id)
      .eq("owner_uid", actor.uid);
    if (error) throw error;

    return NextResponse.json({ ok: true, unfiled: unfiled ?? 0 });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[vault:folders:delete]", err);
    return NextResponse.json({ error: "Failed to delete folder" }, { status: 500 });
  }
}
