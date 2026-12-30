import { forward } from "@/lib/portal-assistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Texting numbers for Edit Profile, answered by the portal (where every
 * phone-system change is made, logged and undoable): GET ?email= lists the
 * company's texting numbers with where each goes and that person's
 * extension; PUT { email, number } routes a number to their extension.
 */
export async function GET(req: Request) {
  return forward(req, "numbers");
}

export async function PUT(req: Request) {
  return forward(req, "numbers");
}
