import { forward } from "@/lib/portal-assistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => forward(req, "setting");
export const PUT = (req: Request) => forward(req, "setting");
