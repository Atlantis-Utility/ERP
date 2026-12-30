import { requireAdmin } from "@/lib/api-auth";
import { marketingFailure } from "@/lib/marketing/respond";
import { voiceSample } from "@/lib/marketing/voice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

/** One voice saying a short line, so it can be heard before it is chosen. */
export async function GET(req: Request) {
  try {
    await requireAdmin();
    const wav = await voiceSample(new URL(req.url).searchParams.get("id") ?? "");
    return new Response(new Uint8Array(wav), {
      headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=86400" },
    });
  } catch (err) {
    return marketingFailure(err, "voice");
  }
}
