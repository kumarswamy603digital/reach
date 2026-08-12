import { getSessionUser } from "../../../../lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Returns the signed-in user (from the session cookie) and their subscription
 * status. 401 when there is no valid session. Used by the landing page to
 * switch between signed-out and signed-in navigation.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getSessionUser(request);
  if (!user) {
    return Response.json({ error: "Not signed in" }, { status: 401 });
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let subscribed = false;

  if (supabaseUrl && serviceRoleKey) {
    try {
      const response = await fetch(
        `${supabaseUrl.replace(/\/$/, "")}/rest/v1/users?` +
          `id=eq.${encodeURIComponent(user.id)}&select=subscribed`,
        {
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
          cache: "no-store",
        },
      );
      if (response.ok) {
        const rows = (await response.json()) as Array<{
          subscribed: boolean;
        }>;
        subscribed = rows[0]?.subscribed === true;
      }
    } catch {
      // Subscription status is best-effort; a failed fetch still returns the
      // signed-in user.
    }
  }

  return Response.json({ user, subscribed });
}
