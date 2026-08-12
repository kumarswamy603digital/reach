export const runtime = "nodejs";

interface SupabaseAuthUser {
  id?: string;
  email?: string;
  email_confirmed_at?: string | null;
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  return authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : null;
}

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
    console.error("[auth/subscribe] Supabase is not configured");
    return Response.json(
      { error: "Subscription activation is temporarily unavailable" },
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
      { error: "This magic link is invalid or has expired" },
      { status: 401 },
    );
  }

  const user = (await userResponse.json()) as SupabaseAuthUser;
  if (!user.id || !user.email || !user.email_confirmed_at) {
    return Response.json(
      { error: "Confirm your email before subscribing" },
      { status: 403 },
    );
  }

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
      body: JSON.stringify({
        id: user.id,
        email: user.email,
        subscribed: true,
        email_frequency: "daily",
      }),
      cache: "no-store",
    },
  );

  if (!profileResponse.ok) {
    const details = await profileResponse.text();
    console.error(
      `[auth/subscribe] Profile upsert failed (${profileResponse.status}): ${details.slice(0, 300)}`,
    );
    return Response.json(
      { error: "Could not activate the subscription" },
      { status: 502 },
    );
  }

  const secureCookie = new URL(request.url).protocol === "https:" ? "; Secure" : "";

  return Response.json(
    {
      success: true,
      email: user.email,
      message: "You're subscribed to the daily briefing.",
      dashboard_url: "/dashboard",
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
