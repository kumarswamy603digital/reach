import type { RateLimitHit, RateLimitStore } from "./limiter";

/**
 * Supabase-backed rate limit store (shared state across serverless instances).
 *
 * Uses a `rate_limits` table with atomic upserts so limits are enforced
 * consistently even when Vercel fans requests across many cold starts.
 *
 * Not yet implemented — the MVP uses the in-memory store. Flip
 * `RATE_LIMIT_STORE=supabase` after creating the table and deploying.
 */
export class SupabaseRateLimitStore implements RateLimitStore {
  constructor(
    private readonly config: {
      supabaseUrl: string;
      serviceRoleKey: string;
    },
  ) {
    if (!config.supabaseUrl || !config.serviceRoleKey) {
      throw new Error(
        "SupabaseRateLimitStore requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY",
      );
    }
  }

  async hit(_key: string, _windowSeconds: number): Promise<RateLimitHit> {
    throw new Error(
      "SupabaseRateLimitStore.hit is not implemented yet. Use the in-memory store instead.",
    );
  }

  async reset(_key: string): Promise<void> {
    throw new Error(
      "SupabaseRateLimitStore.reset is not implemented yet. Use the in-memory store instead.",
    );
  }
}
