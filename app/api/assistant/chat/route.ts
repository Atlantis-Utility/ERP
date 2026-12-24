import { forward } from "@/lib/portal-assistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const GET = (req: Request) => forward(req, "chat");
export const POST = (req: Request) => forward(req, "chat");
