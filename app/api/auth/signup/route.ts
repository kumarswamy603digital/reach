import {
  createConfirmedPasswordUser,
  sessionCookie,
  signInWithPassword,
  SupabaseAuthError,
  upsertUserProfile,
} from "../../../../lib/auth/password";
import { enforceRateLimit } from "../../../../lib/rate-limit/apply";
import type { RateLimitConfig } from "../../../../lib/rate-limit/limiter";

export const runtime = "nodejs";

const SIGNUP_RATE_LIMIT: RateLimitConfig = {
  name: "signup",
  limit: 5,
  windowSeconds: 15 * 60,
};

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320;
}

function passwordError(value: string): string | null {
  if (value.length < 8) return "Password must be at least 8 characters";
  if (value.length > 72) return "Password must be 72 characters or fewer";
  return null;
}

export async function POST(request: Request): Promise<Response> {
  const blocked = await enforceRateLimit(request.headers, SIGNUP_RATE_LIMIT);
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
  const invalidPassword = passwordError(password);
  if (invalidPassword) {
    return Response.json({ error: invalidPassword }, { status: 400 });
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("[auth/signup] Supabase credentials are not configured");
    return Response.json(
      { error: "Sign up is temporarily unavailable" },
      { status: 503 },
    );
  }

  try {
    await createConfirmedPasswordUser({
      supabaseUrl,
      serviceRoleKey,
      email,
      password,
    });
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
      subscribed: true,
    });

    return Response.json(
      {
        success: true,
        message: "Account created. You are now signed in.",
        user: session.user,
        redirectTo: "/dashboard",
      },
      { headers: { "Set-Cookie": sessionCookie(request, session) } },
    );
  } catch (error) {
    if (error instanceof SupabaseAuthError) {
      console.error(`[auth/signup] Supabase Auth failed (${error.status}): ${error.message}`);
      if (error.status === 409 || error.code === "user_already_exists") {
        return Response.json(
          { error: "An account already exists for this email. Sign in instead." },
          { status: 409 },
        );
      }
      if (error.status === 400 || error.status === 422) {
        return Response.json({ error: error.message }, { status: 400 });
      }
    } else {
      console.error(
        `[auth/signup] Password signup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return Response.json(
      { error: "Could not create your account. Please try again." },
      { status: 502 },
    );
  }
}
