import { forward } from "@/lib/portal-assistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The administrator's saved conversations with the assistant, kept in the portal. */
export const GET = (req: Request) => forward(req, "chats");
