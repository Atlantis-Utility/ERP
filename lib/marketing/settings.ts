import { createServiceRoleClient } from "@/lib/supabase/server";
import type { Platform } from "./types";

const KEY = "marketing";

interface MarketingSettings {
  /** Which account to use on a network that has more than one connected. */
  channels?: Partial<Record<Platform, string>>;
  /** The voice that narrates the videos. */
  voice?: string;
}

export async function readSettings(): Promise<MarketingSettings> {
  const { data, error } = await createServiceRoleClient().from("settings").select("value").eq("key", KEY).maybeSingle();
  if (error) throw error;
  return (data?.value as MarketingSettings | null) ?? {};
}

/** Changes the parts given and leaves the rest. */
export async function saveSettings(part: MarketingSettings): Promise<void> {
  const value = { ...(await readSettings()), ...part };
  const { error } = await createServiceRoleClient().from("settings").upsert({ key: KEY, value });
  if (error) throw error;
}
