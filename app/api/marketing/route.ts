import { NextResponse } from "next/server";
import { requireAiAbility } from "@/lib/ai-access-server";
import { MARKETING_AI } from "@/lib/ai-access";
import { requireAdmin } from "@/lib/api-auth";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { isAnalysisConfigured } from "@/lib/email-intel/analyze";
import { isBufferConfigured, listChannels } from "@/lib/marketing/buffer";
import { draftOutreach, weeklyReport } from "@/lib/marketing/outreach";
import { MarketingError } from "@/lib/marketing/errors";
import { chooseChannel, draftAhead, loadStarterWeek, syncDeliveries } from "@/lib/marketing/posts";
import { marketingFailure } from "@/lib/marketing/respond";
import { readSettings, saveSettings } from "@/lib/marketing/settings";
import { readBrief, refreshBrief } from "@/lib/marketing/research";
import { isVoiceConfigured, listVoices } from "@/lib/marketing/voice";
import { addDays, officeDate } from "@/lib/marketing/time";
import { PLATFORMS, type BufferChannel, type Platform, type Voice } from "@/lib/marketing/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET() {
  try {
    await requireAdmin();
    const sb = createServiceRoleClient();
    const [posts, outreach] = await Promise.all([
      sb.from("marketing_posts").select("*").gte("post_date", addDays(officeDate(), -30)).order("post_date"),
      sb.from("marketing_outreach").select("*").in("status", ["draft", "sent"]).order("created_at", { ascending: false }).limit(200),
    ]);
    if (posts.error) throw posts.error;
    if (outreach.error) throw outreach.error;

    let channels: BufferChannel[] = [];
    let bufferError: string | null = null;
    let voices: Voice[] = [];
    let voiceError: string | null = null;
    const [settings, report] = await Promise.all([
      readSettings(),
      weeklyReport(),
      isBufferConfigured() && listChannels().then((c) => { channels = c; }, (e: Error) => { bufferError = e.message; }),
      isVoiceConfigured() && listVoices().then((v) => { voices = v; }, (e: Error) => {
        voiceError = e instanceof MarketingError ? e.message : "Google's voice service didn't answer. Refresh to try again.";
      }),
    ]);
    return NextResponse.json({
      posts: posts.data, outreach: outreach.data, channels, bufferError,
      chosen: settings.channels ?? {}, report,
      voiceReady: isVoiceConfigured(), voices, voiceError, voice: settings.voice ?? null,
      bufferReady: isBufferConfigured(), aiReady: isAnalysisConfigured(),
      // What the weekly research found. Shown so a person can read what is
      // shaping the drafts rather than taking it on trust.
      research: await readBrief().catch(() => null),
    });
  } catch (err) {
    return marketingFailure(err, "load");
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const body = (await req.json().catch(() => ({}))) as { action?: string; service?: Platform; channelId?: string; voiceId?: string };
    switch (body.action) {
      case "start":    return NextResponse.json({ note: `${await loadStarterWeek()} posts added for you to approve` });
      case "draft": {
        await requireAiAbility(MARKETING_AI, "AI writing");
        const n = await draftAhead();
        return NextResponse.json({ note: n ? `${n} posts drafted` : "The week ahead is already full" });
      }
      case "sync":     await syncDeliveries(); return NextResponse.json({ note: "Up to date" });
      case "research": {
        const b = await refreshBrief();
        return NextResponse.json({ note: `Read ${b.sources.length} sources, $${b.costUsd.toFixed(2)}` });
      }
      case "outreach": {
        await requireAiAbility(MARKETING_AI, "AI writing");
        const r = await draftOutreach();
        if (!r.drafted && r.notes.length) throw new Error(r.notes[0]);
        return NextResponse.json({ note: r.drafted ? `${r.drafted} emails drafted` : "No new leads with an email address" });
      }
      case "channel": {
        if (!PLATFORMS.some((p) => p.key === body.service) || !body.channelId) throw new MarketingError("Choose an account");
        await chooseChannel(body.service!, body.channelId);
        return NextResponse.json({ note: "Saved" });
      }
      case "voice": {
        if (!(await listVoices()).some((v) => v.id === body.voiceId)) throw new MarketingError("Choose a voice from the list");
        await saveSettings({ voice: body.voiceId });
        return NextResponse.json({ note: "Voice saved" });
      }
      default: throw new MarketingError("Unknown action");
    }
  } catch (err) {
    return marketingFailure(err, "action");
  }
}
