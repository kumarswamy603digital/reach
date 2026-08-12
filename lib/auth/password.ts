const AUTH_TIMEOUT_MS = 15_000;

export interface PasswordSession {
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    email: string;
  };
}

interface AdminUser {
  id?: string;
  email?: string;
  email_confirmed_at?: string | null;
}

interface PasswordTokenPayload {
  access_token?: string;
  expires_in?: number;
  user?: AdminUser;
  error?: string;
  error_code?: string;
  msg?: string;
}

export class SupabaseAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = "SupabaseAuthError";
  }
}

function normalizedBaseUrl(url: string): string {
  return url.replace(/\/$/, "");
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, cache: "no-store", signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function errorFromResponse(response: Response): Promise<SupabaseAuthError> {
  const payload = (await response.json().catch(() => ({}))) as PasswordTokenPayload;
  return new SupabaseAuthError(
    response.status,
    payload.error_code,
    payload.msg ?? payload.error ?? `Supabase Auth returned HTTP ${response.status}`,
  );
}

function serviceHeaders(serviceRoleKey: string): Record<string, string> {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

async function findUserByEmail(
  supabaseUrl: string,
  serviceRoleKey: string,
  email: string,
): Promise<AdminUser | null> {
  const response = await fetchWithTimeout(
    `${normalizedBaseUrl(supabaseUrl)}/auth/v1/admin/users?page=1&per_page=1000`,
    { headers: serviceHeaders(serviceRoleKey) },
  );
  if (!response.ok) throw await errorFromResponse(response);

  const payload = (await response.json()) as { users?: AdminUser[] };
  return payload.users?.find(
    (user) => user.email?.trim().toLocaleLowerCase() === email,
  ) ?? null;
}

export async function createConfirmedPasswordUser(options: {
  supabaseUrl: string;
  serviceRoleKey: string;
  email: string;
  password: string;
}): Promise<{ userId: string; upgradedExistingUser: boolean }> {
  const existing = await findUserByEmail(
    options.supabaseUrl,
    options.serviceRoleKey,
    options.email,
  );

  if (existing?.email_confirmed_at) {
    throw new SupabaseAuthError(409, "user_already_exists", "Account already exists");
  }

  const endpoint = existing?.id
    ? `${normalizedBaseUrl(options.supabaseUrl)}/auth/v1/admin/users/${encodeURIComponent(existing.id)}`
    : `${normalizedBaseUrl(options.supabaseUrl)}/auth/v1/admin/users`;
  const response = await fetchWithTimeout(endpoint, {
    method: existing?.id ? "PUT" : "POST",
    headers: serviceHeaders(options.serviceRoleKey),
    body: JSON.stringify({
      email: options.email,
      password: options.password,
      email_confirm: true,
    }),
  });
  if (!response.ok) throw await errorFromResponse(response);

  const user = (await response.json()) as AdminUser;
  if (!user.id) {
    throw new SupabaseAuthError(502, "invalid_response", "Supabase did not return a user id");
  }
  return { userId: user.id, upgradedExistingUser: Boolean(existing?.id) };
}

export async function signInWithPassword(options: {
  supabaseUrl: string;
  anonKey: string;
  email: string;
  password: string;
}): Promise<PasswordSession> {
  const response = await fetchWithTimeout(
    `${normalizedBaseUrl(options.supabaseUrl)}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: {
        apikey: options.anonKey,
        Authorization: `Bearer ${options.anonKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: options.email, password: options.password }),
    },
  );
  if (!response.ok) throw await errorFromResponse(response);

  const payload = (await response.json()) as PasswordTokenPayload;
  if (!payload.access_token || !payload.user?.id || !payload.user.email) {
    throw new SupabaseAuthError(502, "invalid_response", "Supabase returned an incomplete session");
  }

  return {
    accessToken: payload.access_token,
    expiresIn: payload.expires_in ?? 3600,
    user: { id: payload.user.id, email: payload.user.email },
  };
}

export async function upsertUserProfile(options: {
  supabaseUrl: string;
  serviceRoleKey: string;
  user: { id: string; email: string };
  subscribed?: boolean;
}): Promise<void> {
  const params = new URLSearchParams({ on_conflict: "id" });
  const response = await fetchWithTimeout(
    `${normalizedBaseUrl(options.supabaseUrl)}/rest/v1/users?${params}`,
    {
      method: "POST",
      headers: {
        ...serviceHeaders(options.serviceRoleKey),
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({
        id: options.user.id,
        email: options.user.email,
        ...(options.subscribed === undefined
          ? {}
          : { subscribed: options.subscribed, email_frequency: "daily" }),
      }),
    },
  );
  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Could not save the user profile (${response.status}): ${details.slice(0, 300)}`);
  }
}

export function sessionCookie(request: Request, session: PasswordSession): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const maxAge = Math.max(60, Math.min(session.expiresIn, 7 * 24 * 60 * 60));
  return (
    `painline-access-token=${session.accessToken}; Path=/; Max-Age=${maxAge}; ` +
    `HttpOnly; SameSite=Lax${secure}`
  );
}
