/**
 * Session helpers for API routes that authenticate via the
 * `painline-access-token` cookie (set after a magic-link exchange).
 */

import { cookies } from "next/headers";

export interface SessionUser {
  id: string;
  email: string | null;
}

/** Read the access token from the request cookie header, if present. */
export function accessTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === "painline-access-token") {
      return rest.join("=");
    }
  }
  return null;
}

/**
 * Validates the session cookie against Supabase Auth and returns the user.
 * Returns `null` when there is no cookie, the token is invalid/expired, or
 * Supabase is not configured.
 */
export async function getSessionUser(
  request: Request,
): Promise<SessionUser | null> {
  const accessToken = accessTokenFromRequest(request);
  if (!accessToken) {
    return null;
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    return null;
  }

  const normalizedUrl = supabaseUrl.replace(/\/$/, "");
  const response = await fetch(`${normalizedUrl}/auth/v1/user`, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`,
    },
    cache: "no-store",
  });

  if (!response.ok) {
    return null;
  }

  const user = (await response.json()) as { id?: string; email?: string };
  return user.id ? { id: user.id, email: user.email ?? null } : null;
}

/**
 * Validates the session cookie for server components (pages). Same behavior
 * as `getSessionUser`, but reads the cookie from the Next.js request context.
 * Returns `null` when signed out, the token is invalid, or Supabase is not
 * configured.
 */
export async function getServerUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get("painline-access-token")?.value;
  if (!accessToken) {
    return null;
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    return null;
  }

  const normalizedUrl = supabaseUrl.replace(/\/$/, "");
  const response = await fetch(`${normalizedUrl}/auth/v1/user`, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`,
    },
    cache: "no-store",
  });

  if (!response.ok) {
    return null;
  }

  const user = (await response.json()) as { id?: string; email?: string };
  return user.id ? { id: user.id, email: user.email ?? null } : null;
}
