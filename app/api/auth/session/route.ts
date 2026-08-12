export const runtime = "nodejs";

interface SupabaseAuthUser {
  id?: string;
  email?: string;
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  return authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : null;
}

/**
 * Exchanges a magic-link access token for a session cookie.
 *
 * Validates the token against Supabase Auth, ensures a `users` profile row
 * exists, and sets the `painline-access-token` cookie. Does NOT change the
 * user's subscription status — the signup flow uses /api/auth/subscribe for
 * that. Called from the landing page after a `?intent=signin` magic link.
 */
export async function POST(request: Request): Promise<Response> {
  const accessToken = bearerToken(request);
  if (!accessToken) {
    return Response.json({ error: "Missing access token" }, { status: 401 });
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("[auth/session] Supabase is not configured");
    return Response.json(
      { error: "Sign in is temporarily unavailable" },
      { status: 500 },
    );
  }

  const baseUrl = supabaseUrl.replace(/\/$/, "");
  const userResponse = await fetch(`${baseUrl}/auth/v1/user`, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`,
    },
    cache: "no-store",
  });

  if (!userResponse.ok) {
    return Response.json(
      { error: "This sign-in link is invalid or has expired" },
      { status: 401 },
    );
  }

  const user = (await userResponse.json()) as SupabaseAuthUser;
  if (!user.id || !user.email) {
    return Response.json(
      { error: "Could not identify this account" },
      { status: 403 },
    );
  }

  // Ensure a profile row exists so the Library and subscription features
  // have a stable anchor. subscribed/email_frequency keep their defaults.
  const params = new URLSearchParams({ on_conflict: "id" });
  const profileResponse = await fetch(
    `${baseUrl}/rest/v1/users?${params.toString()}`,
    {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({ id: user.id, email: user.email }),
      cache: "no-store",
    },
  );

  if (!profileResponse.ok) {
    const details = await profileResponse.text();
    console.error(
      `[auth/session] Profile upsert failed (${profileResponse.status}): ${details.slice(0, 300)}`,
    );
    return Response.json(
      { error: "Could not start your session" },
      { status: 502 },
    );
  }

  const secureCookie =
    new URL(request.url).protocol === "https:" ? "; Secure" : "";

  return Response.json(
    {
      success: true,
      email: user.email,
      user: { id: user.id, email: user.email },
    },
    {
      headers: {
        "Set-Cookie":
          `painline-access-token=${accessToken}; Path=/; Max-Age=3600; ` +
          `HttpOnly; SameSite=Lax${secureCookie}`,
      },
    },
  );
}
