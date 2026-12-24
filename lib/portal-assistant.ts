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

const PATHS = { chat: "/api/ai/chat", act: "/api/ai/act", setting: "/api/settings/ai" } as const;

/**
 * One request passed through to the portal. "setting" is the assistant's
 * on/off: it lives only in the portal (accounts.ai_assistant), and both
 * apps' Settings read and change that one value, so they can't disagree.
 */
export async function forward(req: Request, path: keyof typeof PATHS): Promise<Response> {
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
  const res = await fetch(`${portal()}${PATHS[path]}`, {
    method: req.method,
    headers: { authorization: `Bearer ${token()}`, "x-acting-as": email, "Content-Type": "application/json" },
    body: req.method === "GET" ? undefined : await req.text(),
    cache: "no-store",
  }).catch(() => null);
  if (!res) return NextResponse.json({ error: "Couldn't reach the portal. Try again." }, { status: 502 });
  const body = await res.text();
  return new NextResponse(body, { status: res.status, headers: { "Content-Type": res.headers.get("content-type") ?? "application/json" } });
}
