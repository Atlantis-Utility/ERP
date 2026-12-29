import { NextResponse } from "next/server";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { createClient, createServiceRoleClient } from "@/lib/supabase/server";
import { ApiAuthError } from "@/lib/api-auth";
import { requireVaultSession } from "@/lib/vault-auth";
import { VAULT_PASSKEYS_TABLE } from "@/lib/vault-server";
import { isEmailConfigured, sendEmail } from "@/lib/email/resend";
import { buildVaultCodeEmail } from "@/lib/email/vault-code-email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RESEND_COOLDOWN_SECONDS = 30;
const VERIFIED_MINUTES = 5;

// Proof of identity for creating or resetting a vault passkey: a one-time
// code sent to the address the person signs in with. It works the same for
// Microsoft, Zoho and password logins, since all of them have an inbox.
//
// The address always comes from the auth account, never from the request, so
// a code can't be redirected to somebody else's inbox.
async function loginAccount(uid: string) {
  const admin = createServiceRoleClient();
  const { data, error } = await admin.auth.admin.getUserById(uid);
  if (error) throw error;
  if (!data.user?.email) throw new ApiAuthError("Your login has no email address, ask an administrator for help", 400);
  return { admin, email: data.user.email, lastSentAt: data.user.recovery_sent_at };
}

/** Sends a code. */
export async function POST() {
  try {
    const supabase = await createClient();
    const actor = await requireVaultSession(supabase);

    if (!isEmailConfigured()) {
      return NextResponse.json(
        { error: "Email isn't configured on this deployment, so the code can't be sent." },
        { status: 503 },
      );
    }

    const { admin, email, lastSentAt } = await loginAccount(actor.uid);

    // Supabase stamps this each time it mints a code or link for the account.
    const elapsed = lastSentAt ? (Date.now() - new Date(lastSentAt).getTime()) / 1000 : Infinity;
    if (elapsed < RESEND_COOLDOWN_SECONDS) {
      const wait = Math.min(RESEND_COOLDOWN_SECONDS, Math.ceil(RESEND_COOLDOWN_SECONDS - elapsed));
      return NextResponse.json(
        { error: `Please wait ${wait} second${wait === 1 ? "" : "s"} before requesting a code` },
        { status: 429 },
      );
    }

    const { data: link, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (error || !link?.properties?.email_otp) throw error ?? new Error("generateLink returned no code");

    await sendEmail({ to: email, ...buildVaultCodeEmail({ code: link.properties.email_otp }) });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[vault:verify-email:send]", err);
    return NextResponse.json({ error: "Couldn't send the code, please try again" }, { status: 500 });
  }
}

/** Checks a code, and opens a short window to set a passkey. */
export async function PUT(req: Request) {
  try {
    const supabase = await createClient();
    const actor = await requireVaultSession(supabase);
    const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
    const code = typeof body?.code === "string" ? body.code.replace(/\s/g, "") : "";
    // Supabase lets a project choose a code length from 6 to 10 digits.
    if (!/^\d{6,10}$/.test(code)) {
      return NextResponse.json({ error: "Enter the code from your email" }, { status: 400 });
    }

    const { email } = await loginAccount(actor.uid);

    // Redeeming a code signs in. That happens on a throwaway in-memory
    // client, so the browser's own session and cookies aren't touched.
    const verifier = createSupabaseClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
    );
    const { data, error } = await verifier.auth.verifyOtp({ email, token: code, type: "magiclink" });
    if (error) {
      if (error.status === 429) {
        return NextResponse.json({ error: "Too many attempts, try again in a few minutes" }, { status: 429 });
      }
      if (!error.status || error.status >= 500) throw error;
      return NextResponse.json({ error: "That code is incorrect or has expired" }, { status: 400 });
    }
    // "local" ends only the throwaway session, not the person's real one.
    await verifier.auth.signOut({ scope: "local" });
    if (data.user?.id !== actor.uid) {
      return NextResponse.json({ error: "That code is incorrect or has expired" }, { status: 400 });
    }

    // The column predates email codes, when Microsoft was the only proof.
    const { error: stampErr } = await supabase.from(VAULT_PASSKEYS_TABLE).upsert(
      { uid: actor.uid, ms_verified_until: new Date(Date.now() + VERIFIED_MINUTES * 60 * 1000).toISOString() },
      { onConflict: "uid" },
    );
    if (stampErr) throw stampErr;

    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[vault:verify-email:check]", err);
    return NextResponse.json({ error: "Couldn't check the code, please try again" }, { status: 500 });
  }
}
