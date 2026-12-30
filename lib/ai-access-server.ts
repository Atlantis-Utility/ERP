import "server-only";
import { createClient, createServiceRoleClient } from "@/lib/supabase/server";
import { ApiAuthError } from "@/lib/api-auth";
import { aiAbilitiesOf } from "@/lib/ai-access";

/** The signed-in person's AI abilities (lib/ai-access.ts). */
export async function myAiAbilities(): Promise<string[]> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email) throw new ApiAuthError("Missing or invalid session", 401);
  const { data } = await createServiceRoleClient().from("employees").select("data").ilike("email", user.email).maybeSingle();
  return aiAbilitiesOf((data?.data as { aiAccess?: unknown } | null)?.aiAccess);
}

/** Refuses unless the ability is ticked for them. */
export async function requireAiAbility(key: string, what: string): Promise<void> {
  if (!(await myAiAbilities()).includes(key)) {
    throw new ApiAuthError(`${what} isn't switched on for you. An administrator can turn it on in your profile.`, 403);
  }
}
