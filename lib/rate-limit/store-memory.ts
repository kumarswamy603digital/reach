import type { RateLimitHit, RateLimitStore } from "./limiter";

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * In-memory rate limit store.
 *
 * Suitable for:
 * - unit tests
 * - single-instance long-running Node servers (no serverless)
 * - fallback when Supabase is unreachable
 *
 * NOT suitable for serverless / multi-instance: each invocation gets fresh
 * memory, so attackers can simply spread across instances to bypass limits.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, Bucket>();

  /** Optional periodic cleanup of expired entries. Defaults to disabled. */
  constructor(
    private readonly options: { sweepIntervalMs?: number } = {},
  ) {
    if (options.sweepIntervalMs && options.sweepIntervalMs > 0) {
      const interval = options.sweepIntervalMs;
      const timer = setInterval(() => this.sweep(), interval);
      // Don't keep the Node process alive just for sweeping.
      timer.unref?.();
    }
  }

  async hit(key: string, windowSeconds: number): Promise<RateLimitHit> {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      const bucket: Bucket = { count: 1, resetAt: now + windowSeconds * 1000 };
      this.buckets.set(key, bucket);
      return { count: bucket.count, resetAt: bucket.resetAt };
    }
    existing.count += 1;
    return { count: existing.count, resetAt: existing.resetAt };
  }

  async reset(key: string): Promise<void> {
    this.buckets.delete(key);
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) {
        this.buckets.delete(key);
      }
    }
  }
}
