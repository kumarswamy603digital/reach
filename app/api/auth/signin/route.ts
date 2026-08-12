import {
  sessionCookie,
  signInWithPassword,
  SupabaseAuthError,
  upsertUserProfile,
} from "../../../../lib/auth/password";
import { enforceRateLimit } from "../../../../lib/rate-limit/apply";
import type { RateLimitConfig } from "../../../../lib/rate-limit/limiter";

export const runtime = "nodejs";

const SIGNIN_RATE_LIMIT: RateLimitConfig = {
  name: "signin",
  limit: 5,
  windowSeconds: 15 * 60,
};

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320;
}

export async function POST(request: Request): Promise<Response> {
  const blocked = await enforceRateLimit(request.headers, SIGNIN_RATE_LIMIT);
  if (blocked) return blocked;

  let body: { email?: unknown; password?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; password?: unknown };
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const email = typeof body.email === "string"
    ? body.email.trim().toLocaleLowerCase()
    : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!isValidEmail(email)) {
    return Response.json({ error: "Enter a valid email address" }, { status: 400 });
  }
  if (!password) {
    return Response.json({ error: "Enter your password" }, { status: 400 });
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("[auth/signin] Supabase credentials are not configured");
    return Response.json(
      { error: "Sign in is temporarily unavailable" },
      { status: 503 },
    );
  }

  try {
    const session = await signInWithPassword({
      supabaseUrl,
      anonKey,
      email,
      password,
    });
    await upsertUserProfile({
      supabaseUrl,
      serviceRoleKey,
      user: session.user,
    });

    return Response.json(
      {
        success: true,
        message: "Signed in successfully.",
        user: session.user,
        redirectTo: "/dashboard",
      },
      { headers: { "Set-Cookie": sessionCookie(request, session) } },
    );
  } catch (error) {
    if (error instanceof SupabaseAuthError) {
      console.error(`[auth/signin] Supabase Auth failed (${error.status}): ${error.message}`);
      if (
        error.status === 400 ||
        error.status === 401 ||
        error.code === "invalid_credentials"
      ) {
        return Response.json(
          { error: "Incorrect email or password" },
          { status: 401 },
        );
      }
    } else {
      console.error(
        `[auth/signin] Password sign-in failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return Response.json(
      { error: "Could not sign you in. Please try again." },
      { status: 502 },
    );
  }
}
