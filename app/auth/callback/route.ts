import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

// OAuth (Microsoft) sign-in lands here with a PKCE `code` param, Supabase
// requires exchanging it for a session server-side before the browser has
// a valid cookie. Without this route, signInWithOAuth's redirectTo never
// completes the sign-in and the app bounces back to /login.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = searchParams.get("next") ?? "/";

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      const redirectUrl = new URL(next, origin);

      // loginWithMicrosoft() requests Calendars.Read as part of this same
      // OAuth grant, so Microsoft hands back a calendar-scoped refresh token
      // right here, store it now and calendar sync needs zero extra
      // consent screens. If it's missing (e.g. Azure app registration
      // mismatch, or this was a password-based login with no Azure OAuth at
      // all), fall back to the standalone connect flow via ?post_login=1
      // (see DataPreloader.tsx).
      const providerRefreshToken = data.session?.provider_refresh_token;
      if (!providerRefreshToken) {
        redirectUrl.searchParams.set("post_login", "1");
      }

      const res = NextResponse.redirect(redirectUrl);

      if (providerRefreshToken) {
        res.cookies.set("outlook_refresh", providerRefreshToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          maxAge: 60 * 60 * 24 * 90, // 90 days
          path: "/",
        });
        res.cookies.set("outlook_connected", "1", {
          httpOnly: false,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          maxAge: 60 * 60 * 24 * 90,
          path: "/",
        });
      }

      return res;
    }
  }

  return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
}
