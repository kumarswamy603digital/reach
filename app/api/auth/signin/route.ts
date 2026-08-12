import { enforceRateLimit } from "../../../../lib/rate-limit/apply";
import type { RateLimitConfig } from "../../../../lib/rate-limit/limiter";

export const runtime = "nodejs";

const AUTH_TIMEOUT_MS = 15_000;

const SIGNIN_RATE_LIMIT: RateLimitConfig = {
  name: "signin",
  limit: 5,
  windowSeconds: 15 * 60, // 15 minutes
};

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320;
}

function hasValidSupabaseConfig(url: string | undefined, key: string | undefined): boolean {
  if (!url || !key || /YOUR_|REPLACE_|YOUR_PROJECT/i.test(`${url}${key}`)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && key.length >= 20;
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  const blocked = await enforceRateLimit(request.headers, SIGNIN_RATE_LIMIT);
  if (blocked) return blocked;

  let body: { email?: unknown };
  try {
    body = (await request.json()) as { email?: unknown };
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const email = typeof body.email === "string"
    ? body.email.trim().toLocaleLowerCase()
    : "";
  if (!isValidEmail(email)) {
    return Response.json(
      { error: "Enter a valid email address" },
      { status: 400 },
    );
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!hasValidSupabaseConfig(supabaseUrl, anonKey)) {
    console.error("[auth/signin] Supabase Auth has missing or placeholder credentials");
    return Response.json(
      {
        error:
          "Sign in is not configured yet. Add the real SUPABASE_URL and " +
          "SUPABASE_ANON_KEY to .env.local, then restart the server.",
      },
      { status: 503 },
    );
  }

  const configuredSupabaseUrl = supabaseUrl as string;
  const configuredAnonKey = anonKey as string;
  const baseUrl = process.env.AUTH_REDIRECT_URL ?? new URL("/", request.url);
  const redirectTo = new URL(baseUrl.toString());
  redirectTo.searchParams.set("intent", "signin");

  const endpoint = new URL(
    "/auth/v1/otp",
    `${configuredSupabaseUrl.replace(/\/$/, "")}/`,
  );
  endpoint.searchParams.set("redirect_to", redirectTo.toString());

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        apikey: configuredAnonKey,
        Authorization: `Bearer ${configuredAnonKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, create_user: false }),
      cache: "no-store",
      signal: controller.signal,
    });

    if (!response.ok) {
      const details = await response.text();
      console.error(
        `[auth/signin] Supabase OTP failed (${response.status}): ${details.slice(0, 300)}`,
      );
      return Response.json(
        {
          error:
            response.status === 429
              ? "Too many attempts. Please wait before trying again."
              : "Could not send the sign-in link. Please try again.",
        },
        { status: response.status === 429 ? 429 : 502 },
      );
    }

    return Response.json({
      success: true,
      message: "Check your inbox and click the sign-in link to continue.",
    });
  } catch (error) {
    console.error(
      `[auth/signin] Sign-in link request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return Response.json(
      { error: "Could not send the sign-in link. Please try again." },
      { status: 502 },
    );
  } finally {
    clearTimeout(timeout);
  }
}
