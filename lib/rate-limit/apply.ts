import { checkRateLimit, type RateLimitConfig } from "./limiter";
import { getRateLimitStore } from "./store";
import { buildIdentifier, getClientIp } from "./identifier";

/**
 * Apply rate limiting to a route handler or server action.
 *
 * Returns a 429 `Response` when the request should be blocked, or `null`
 * when the request is allowed. Call sites should:
 *
 * ```ts
 * // In a route handler:
 * const blocked = await enforceRateLimit(request.headers, SIGNUP_LIMIT);
 * if (blocked) return blocked;
 *
 * // In a server component:
 * const blocked = await enforceRateLimit(await headers(), DASHBOARD_LIMIT, { userId: user.id });
 * if (blocked) return new Response("...", { status: 429 });
 * ```
 *
 * Pass `userId` when the route is authenticated so the limiter can scope
 * the bucket per-user (otherwise it falls back to client IP).
 */
export async function enforceRateLimit(
  headers: Headers,
  config: RateLimitConfig,
  options: { userId?: string | null } = {},
): Promise<Response | null> {
  const identifier = buildIdentifier(
    "ip",
    getClientIp(headers),
    options.userId ? `u:${options.userId}` : null,
  );

  const decision = await checkRateLimit(
    getRateLimitStore(),
    config,
    identifier,
  );

  if (decision.allowed) {
    return null;
  }

  return new Response(
    JSON.stringify({ error: "Too many requests. Please slow down." }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "X-RateLimit-Limit": String(config.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(Math.floor(decision.resetAt / 1000)),
        "Retry-After": String(decision.retryAfterSeconds),
      },
    },
  );
}
