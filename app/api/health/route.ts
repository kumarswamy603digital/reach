import { checkSystemHealth } from "../../../lib/monitoring/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Health endpoint: reports whether all three cron jobs ran successfully in
 * the last 24h and whether Supabase, Groq, and Resend are reachable.
 * Returns 200 when everything is healthy, 503 otherwise. The payload is
 * non-sensitive: no credentials and no raw provider responses.
 */
export async function GET(): Promise<Response> {
  const health = await checkSystemHealth({
    supabaseUrl: process.env.SUPABASE_URL ?? "",
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
    groqApiKey: process.env.GROQ_API_KEY,
    resendApiKey: process.env.RESEND_API_KEY,
  });

  return Response.json(health, {
    status: health.ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
