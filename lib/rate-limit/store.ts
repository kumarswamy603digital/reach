import { MemoryRateLimitStore } from "./store-memory";
import type { RateLimitStore } from "./limiter";

/**
 * Pick the rate limit store at runtime.
 *
 * Default: in-memory. Simple, zero infra, no extra latency.
 *
 * Set `RATE_LIMIT_STORE=supabase` together with the Supabase credentials to
 * switch to the shared Supabase-backed store. The Supabase store is the
 * recommended choice on serverless (Vercel) because in-memory state does not
 * survive across cold starts or instances.
 */

let cached: RateLimitStore | null = null;

export function getRateLimitStore(): RateLimitStore {
  if (cached) return cached;

  const backend = (process.env.RATE_LIMIT_STORE ?? "memory").toLowerCase();

  if (backend === "supabase") {
    const { SupabaseRateLimitStore } = require("./store-supabase") as typeof import("./store-supabase");
    cached = new SupabaseRateLimitStore({
      supabaseUrl: process.env.SUPABASE_URL ?? "",
      serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
    });
    return cached;
  }

  cached = new MemoryRateLimitStore({
    sweepIntervalMs: 5 * 60 * 1000, // 5 minutes
  });
  return cached;
}

/** Test helper: forget the cached store so a new one is constructed. */
export function __resetRateLimitStore(): void {
  cached = null;
}
