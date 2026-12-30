import { requireAdmin } from "@/lib/api-auth";
import { renderVideo } from "@/lib/marketing/media";
import { MarketingError } from "@/lib/marketing/errors";
import { getPost } from "@/lib/marketing/posts";
import { marketingFailure } from "@/lib/marketing/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** The video exactly as it would be published. Made on request, so it always matches the words. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;
    const post = await getPost(id);
    if (post.format !== "video") throw new MarketingError("That post isn't a video");
    const mp4 = await renderVideo(post);
    // Streamed, because a function may not send more than 4.5 MB in one piece.
    return new Response(new Blob([new Uint8Array(mp4)]).stream(), {
      headers: { "Content-Type": "video/mp4", "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    return marketingFailure(err, "video");
  }
}
