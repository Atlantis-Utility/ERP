import { forward } from "@/lib/portal-assistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const POST = (req: Request) => forward(req, "act");
