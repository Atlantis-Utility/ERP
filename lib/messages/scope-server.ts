import "server-only";
import { createClient, createServiceRoleClient } from "@/lib/supabase/server";
import { ApiAuthError } from "@/lib/api-auth";
import { getMessageSessions, ourDomain } from "@/lib/ringlogix";
import { normalizeSession, type RawMessageSession } from "@/lib/ringlogix-messages";
import { ALL_MESSAGES, inScope, maySendFrom, scopeOf, type MessagesScope, type ScopedConversation } from "@/lib/messages/scope";

/**
 * Who is reading Messages and how much of it they hold. Administrators,
 * and logins with no employee record (the ERP's older admins), see all.
 */
export interface MessagesViewer { isAdmin: boolean; scope: MessagesScope }

export async function messagesViewer(): Promise<MessagesViewer> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const email = user?.email ?? "";
  if (!email) throw new ApiAuthError("Missing or invalid session", 401);
  const { data } = await createServiceRoleClient().from("employees").select("data").ilike("email", email).maybeSingle();
  const record = (data?.data ?? null) as { accessRole?: string; messagesScope?: unknown } | null;
  if (!record || record.accessRole === "Administrator") return { isAdmin: true, scope: ALL_MESSAGES };
  return { isAdmin: false, scope: scopeOf(record.messagesScope) };
}

export const limited = (v: MessagesViewer) => !v.isAdmin && v.scope.mode !== "all";

/** Whether they see this conversation. */
export function sees(v: MessagesViewer, c: ScopedConversation): boolean {
  return !limited(v) || inScope(v.scope, v.scope.extension, c);
}

/** Someone with limited Messages reads Atlantis's own mailbox only. */
export function requireDomain(v: MessagesViewer, domain: string): void {
  if (limited(v) && domain !== ourDomain()) throw new ApiAuthError("That conversation isn't available.", 404);
}

/** For routes acting on one conversation: 404 when it's outside their scope. */
export async function requireConversation(v: MessagesViewer, domain: string, sessionId: string): Promise<void> {
  if (!limited(v)) return;
  requireDomain(v, domain);
  const rows = ((await getMessageSessions(domain, "*").catch(() => [])) ?? []) as RawMessageSession[];
  const row = rows.find((r) => r.session_id === sessionId);
  if (!row || !sees(v, normalizeSession(row))) throw new ApiAuthError("That conversation isn't available.", 404);
}

export function maySend(v: MessagesViewer, fromNumber: string): boolean {
  return !limited(v) || maySendFrom(v.scope, fromNumber);
}
