import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { ApiAuthError } from "@/lib/api-auth";
import { requireVaultSession, requireVaultUnlocked } from "@/lib/vault-auth";
import { VAULT_FOLDERS_TABLE, VAULT_ENTRY_FOLDERS_TABLE, toVaultFolder } from "@/lib/vault-server";
import { VAULT_FOLDER_COLORS } from "@/lib/vault-types";
import type { VaultFolderInput } from "@/lib/vault-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_NAME = 60;
const MAX_FOLDERS = 60;

const COLORS = new Set(VAULT_FOLDER_COLORS.map((c) => c.value));

/**
 * Your folders.
 *
 * Personal to the caller at the DB layer as well as here - there is no
 * admin override on vault_folders, so even an administrator reading this
 * route gets their own rail and nobody else's. How a colleague arranged
 * their credentials is not a credential, so the recovery override that
 * exists on the entries themselves buys nothing here.
 */
export async function GET() {
  try {
    const supabase = await createClient();
    const actor = await requireVaultSession(supabase);
    await requireVaultUnlocked(supabase, actor.uid);

    const { data, error } = await supabase
      .from(VAULT_FOLDERS_TABLE)
      .select("*")
      .eq("owner_uid", actor.uid)
      .order("sort_order")
      .order("name");
    if (error) throw error;

    const folders = (data ?? []).map(toVaultFolder);

    // Counted from the filings rather than trusted from the client, and
    // counted here rather than per folder so the rail is one round trip.
    const { data: filings } = await supabase
      .from(VAULT_ENTRY_FOLDERS_TABLE)
      .select("folder_id")
      .eq("owner_uid", actor.uid);

    const counts = new Map<string, number>();
    for (const f of filings ?? []) {
      const id = f.folder_id as string;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }

    return NextResponse.json({
      folders: folders.map((f) => ({ ...f, entryCount: counts.get(f.id) ?? 0 })),
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[vault:folders:list]", err);
    return NextResponse.json({ error: "Failed to load folders" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const supabase = await createClient();
    const actor = await requireVaultSession(supabase);
    await requireVaultUnlocked(supabase, actor.uid);

    const body = (await req.json()) as VaultFolderInput;
    const name = (body.name ?? "").trim();
    if (!name) return NextResponse.json({ error: "Folder name is required" }, { status: 400 });
    if (name.length > MAX_NAME) {
      return NextResponse.json({ error: `Folder names are limited to ${MAX_NAME} characters` }, { status: 400 });
    }

    const color = COLORS.has(body.color as never) ? body.color : "slate";

    // A rail is something you read at a glance; past a certain length it
    // stops being that and the answer is nested folders, not more rows.
    const { count } = await supabase
      .from(VAULT_FOLDERS_TABLE)
      .select("id", { count: "exact", head: true })
      .eq("owner_uid", actor.uid);
    if ((count ?? 0) >= MAX_FOLDERS) {
      return NextResponse.json({ error: `You can have up to ${MAX_FOLDERS} folders` }, { status: 400 });
    }

    const { data, error } = await supabase
      .from(VAULT_FOLDERS_TABLE)
      .insert({ owner_uid: actor.uid, name, color, sort_order: count ?? 0 })
      .select("*")
      .single();

    // The (owner_uid, name) unique index. Said plainly, because "duplicate
    // key value violates unique constraint" is not an error message.
    if (error?.code === "23505") {
      return NextResponse.json({ error: `You already have a folder called "${name}"` }, { status: 409 });
    }
    if (error) throw error;

    return NextResponse.json({ folder: toVaultFolder(data) }, { status: 201 });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[vault:folders:create]", err);
    return NextResponse.json({ error: "Failed to create folder" }, { status: 500 });
  }
}
