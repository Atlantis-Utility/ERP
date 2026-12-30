import { NextResponse } from "next/server";
import { ApiAuthError } from "@/lib/api-auth";
import { BufferRefused } from "./buffer";
import { MarketingError } from "./errors";

/** One place that decides what a failure says to the person who clicked. */
export function marketingFailure(err: unknown, where: string) {
  if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
  if (err instanceof MarketingError) return NextResponse.json({ error: err.message }, { status: 400 });
  if (err instanceof BufferRefused) return NextResponse.json({ error: err.message }, { status: 502 });
  const code = (err as { code?: string } | null)?.code;
  if (code === "42P01" || code === "PGRST205") {
    return NextResponse.json(
      { error: "The marketing tables don't exist yet. Run supabase/migration-marketing.sql in Supabase.", setup: true },
      { status: 503 },
    );
  }
  if (code === "42703" || code === "PGRST204") {
    return NextResponse.json(
      { error: "The marketing tables need an update. Run supabase/migration-marketing-formats.sql in Supabase.", setup: true },
      { status: 503 },
    );
  }
  console.error(`[marketing:${where}]`, err);
  return NextResponse.json({ error: "That didn't work. Try again in a moment." }, { status: 500 });
}
