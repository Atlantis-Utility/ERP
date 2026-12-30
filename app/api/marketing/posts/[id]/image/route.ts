import { requireAdmin } from "@/lib/api-auth";
import { renderSlide, slideCount } from "@/lib/marketing/card";
import { getPost } from "@/lib/marketing/posts";
import { marketingFailure } from "@/lib/marketing/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One graphic, or one slide with ?slide=, exactly as it would be published. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;
    const post = await getPost(id);
    const slide = Number(new URL(req.url).searchParams.get("slide")) || 0;
    const png = await renderSlide(post, Math.min(Math.max(0, Math.trunc(slide)), slideCount(post) - 1));
    return new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "private, no-store" } });
  } catch (err) {
    return marketingFailure(err, "image");
  }
}
