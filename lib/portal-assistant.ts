import { NextResponse } from "next/server";
import { ApiAuthError, requireAdmin } from "@/lib/api-auth";

/**
 * The assistant lives in the Atlantis portal (its lib/ai/*); the ERP shows the
 * same chat and passes each request through, server to server, acting as the
 * signed-in administrator. PORTAL_URL is the portal's address and
 * PBX_SERVICE_TOKEN the shared secret (32+ characters, the same value in the
 * portal's settings). The portal checks the person is an Atlantis
 * administrator there too, and applies their permissions to everything.
 */
const portal = () => (process.env.PORTAL_URL ?? "").trim().replace(/\/+$/, "");
const token = () => (process.env.PBX_SERVICE_TOKEN ?? "").trim();

export async function forward(req: Request, path: "chat" | "act"): Promise<Response> {
  let email: string;
  try {
    email = (await requireAdmin()).email;
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.status === 403 ? "The assistant is for administrators." : err.message }, { status: err.status });
    throw err;
  }
  if (!portal() || token().length < 32) {
    return NextResponse.json({ error: "The assistant isn't connected to the portal yet (PORTAL_URL and PBX_SERVICE_TOKEN)." }, { status: 503 });
  }
  const res = await fetch(`${portal()}/api/ai/${path}`, {
    method: req.method,
    headers: { authorization: `Bearer ${token()}`, "x-acting-as": email, "Content-Type": "application/json" },
    body: req.method === "POST" ? await req.text() : undefined,
    cache: "no-store",
  }).catch(() => null);
  if (!res) return NextResponse.json({ error: "Couldn't reach the portal. Try again." }, { status: 502 });
  const body = await res.text();
  return new NextResponse(body, { status: res.status, headers: { "Content-Type": res.headers.get("content-type") ?? "application/json" } });
}
