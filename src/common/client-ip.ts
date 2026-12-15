import { normalizeIp } from '@nestjs/throttler';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/** Constant-time string comparison (any lengths: both sides are hashed first). */
export function safeEqual(a: string, b: string) {
  const digest = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(digest(a), digest(b));
}

type ReqLike = {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
};

/**
 * Who a request counts as for rate limits.
 * The painel/cardápio BFFs call the API from their servers, so `req.ip` is their egress IP; they send the
 * real client in `X-Client-IP`, trusted only together with `X-Internal-Key` = INTERNAL_PROXY_KEY.
 * Anything else (no key configured, wrong key, invalid IP) falls back to `req.ip` (trust proxy 1), as before.
 * IPv6 addresses are grouped by /64, like the throttler's default.
 */
export function clientTracker(req: ReqLike, key: string | undefined): string {
  return trustedClientIp(req, key) ?? normalizeIp(req.ip ?? 'unknown', 64);
}

/**
 * The client IP vouched for by a BFF holding the key; undefined when the request can't be told apart from other
 * clients (no key configured, or a direct call), so per-client features that would merge real people stay off.
 */
export function trustedClientIp(
  req: ReqLike,
  key: string | undefined,
): string | undefined {
  const sent = req.headers['x-internal-key'];
  const ip = req.headers['x-client-ip'];
  if (
    key &&
    typeof sent === 'string' &&
    typeof ip === 'string' &&
    isIP(ip.trim()) &&
    safeEqual(sent, key)
  )
    return normalizeIp(ip.trim(), 64);
  return undefined;
}

/**
 * The `sub` of a valid HS256 token signed with `secret` and not expired; undefined for anything else.
 * Same checks as the AuthGuard's verification, done here because the throttler runs before it.
 */
export function verifiedSubject(
  token: string,
  secret: string,
  now = Date.now(),
): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  const [head, body, sig] = parts;
  const expected = createHmac('sha256', secret)
    .update(`${head}.${body}`)
    .digest();
  const received = Buffer.from(sig, 'base64url');
  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected)
  )
    return undefined;
  try {
    const header = JSON.parse(
      Buffer.from(head, 'base64url').toString('utf8'),
    ) as { alg?: unknown };
    const payload = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8'),
    ) as { sub?: unknown; exp?: unknown };
    if (header.alg !== 'HS256') return undefined;
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= now)
      return undefined;
    return typeof payload.sub === 'string' &&
      payload.sub.length > 0 &&
      payload.sub.length <= 64
      ? payload.sub
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Throttle key for logged-in routes: the token's user, once its signature and expiry check out (the throttler runs
 * before the AuthGuard, so a forged `sub` must never pick another user's bucket). Keeps per-user limits per user
 * even while every call arrives from the same BFF IP. No valid token = the client key.
 */
export function userTracker(
  req: ReqLike,
  key: string | undefined,
  jwtSecret: string,
  now = Date.now(),
): string {
  const auth = req.headers['authorization'];
  const token =
    typeof auth === 'string' ? /^Bearer (\S+)$/.exec(auth)?.[1] : undefined;
  const sub = token && verifiedSubject(token, jwtSecret, now);
  return sub ? `u:${sub}` : clientTracker(req, key);
}
