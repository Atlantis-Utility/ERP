import { forward } from "@/lib/portal-assistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One saved conversation: open, save or delete it, in the portal. */
export async function GET(req: Request, { params }: Ctx) { return forward(req, "chats", (await params).id); }
export async function PUT(req: Request, { params }: Ctx) { return forward(req, "chats", (await params).id); }
export async function DELETE(req: Request, { params }: Ctx) { return forward(req, "chats", (await params).id); }
