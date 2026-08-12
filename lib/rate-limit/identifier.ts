/**
 * Helpers for picking a stable identifier for a request.
 *
 * Vercel (and most reverse proxies) put the original client IP first in
 * `x-forwarded-for` and the proxy IP first in `x-real-ip`. We trust the
 * first entry — Vercel strips and rewrites the header on every request so
 * spoofing is not possible behind it.
 */

export function getClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  return "unknown";
}

/**
 * Join non-empty identifier parts with `:` and prefix with the bucket name.
 * Empty / null / undefined parts are dropped so callers can pass optional
 * values (e.g. userId) without producing "ip::user" artifacts.
 */
export function buildIdentifier(
  ...parts: Array<string | number | null | undefined>
): string {
  return parts
    .filter((part): part is string | number =>
      part !== null && part !== undefined && part !== "",
    )
    .map(String)
    .join(":");
}
