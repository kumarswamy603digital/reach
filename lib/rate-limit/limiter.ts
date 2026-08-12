/**
 * Fixed-window rate limiter core.
 *
 * A counter is incremented for every hit. When the window expires, the next
 * hit resets the counter to 1. Fixed-window is sufficient for an MVP: a
 * leaky/sliding window buys very little against the abuse patterns we care
 * about (spam signups, dashboard scraping) and adds real complexity.
 *
 * The store is pluggable so we can swap in-memory for Supabase (or Redis
 * later) without touching call sites.
 */

export interface RateLimitStore {
  /**
   * Atomically increment the counter for `key` and return the new value.
   *
   * Implementations MUST be atomic across concurrent calls so that two
   * parallel requests do not both see `count = limit` and both pass.
   */
  hit(key: string, windowSeconds: number): Promise<RateLimitHit>;
  /** Drop the counter for `key`. Used by tests and manual resets. */
  reset(key: string): Promise<void>;
}

export interface RateLimitHit {
  count: number;
  /** Epoch milliseconds when the current window resets. */
  resetAt: number;
}

export interface RateLimitConfig {
  /** Logical bucket name, e.g. "signup" or "dashboard". */
  name: string;
  /** Maximum allowed hits within the window. */
  limit: number;
  /** Window length in seconds. */
  windowSeconds: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Hits remaining in the current window. Always >= 0. */
  remaining: number;
  /** Epoch milliseconds when the current window resets. */
  resetAt: number;
  /** Seconds the caller should wait before retrying. 0 when allowed. */
  retryAfterSeconds: number;
}

export function bucketKey(name: string, identifier: string): string {
  return `${name}:${identifier}`;
}

/**
 * Increment the counter for `(name, identifier)` and decide whether the
 * call is allowed.
 *
 * The identifier is opaque to the limiter — callers are responsible for
 * scoping it (IP, user id, "ip:userId", etc).
 */
export async function checkRateLimit(
  store: RateLimitStore,
  config: RateLimitConfig,
  identifier: string,
): Promise<RateLimitDecision> {
  const key = bucketKey(config.name, identifier);
  const { count, resetAt } = await store.hit(key, config.windowSeconds);
  const allowed = count <= config.limit;
  const remaining = Math.max(0, config.limit - count);
  const retryAfterSeconds = allowed
    ? 0
    : Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
  return { allowed, remaining, resetAt, retryAfterSeconds };
}
