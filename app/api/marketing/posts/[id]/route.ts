import { NextResponse } from "next/server";
import { requireAiAbility } from "@/lib/ai-access-server";
import { MARKETING_AI } from "@/lib/ai-access";
import { requireAdmin } from "@/lib/api-auth";
import { MarketingError } from "@/lib/marketing/errors";
import { approvePost, movePost, publish, rewritePost, savePost, skipPost, unschedule } from "@/lib/marketing/posts";
import { marketingFailure } from "@/lib/marketing/respond";
import type { Platform, Slide } from "@/lib/marketing/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Approving can make a video, and uploads and makes a call per platform.
export const maxDuration = 300;

interface Body {
  action?: string;
  instruction?: string;
  headline?: string;
  subline?: string;
  slides?: Slide[];
  voiceover?: string;
  captions?: Partial<Record<Platform, string>>;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireAdmin();
    const { id } = await params;
    const body = (await req.json().catch(() => ({}))) as Body;
    switch (body.action) {
      case "approve":    return NextResponse.json(await approvePost(id, actor.email));
      case "publish":    return NextResponse.json(await publish(id));
      case "save":
        if (body.slides && !(Array.isArray(body.slides) && body.slides.every((s) => typeof s?.title === "string" && typeof s?.body === "string" && ["string", "undefined"].includes(typeof s.say)))) {
          throw new MarketingError("Those slides can't be read");
        }
        await savePost(id, body); return NextResponse.json({ note: "Saved" });
      case "unschedule": return NextResponse.json(await unschedule(id));
      case "skip":       await skipPost(id); return NextResponse.json({ note: "Skipped" });
      case "move":       return NextResponse.json({ note: `Moved to ${await movePost(id)}` });
      case "rewrite": {
        const instruction = (body.instruction ?? "").trim().slice(0, 1000);
        if (!instruction) throw new MarketingError("Say what you want changed");
        await requireAiAbility(MARKETING_AI, "AI writing");
        await rewritePost(id, instruction);
        return NextResponse.json({ note: "Rewritten" });
      }
      default: throw new MarketingError("Unknown action");
    }
  } catch (err) {
    return marketingFailure(err, "post");
  }
}
