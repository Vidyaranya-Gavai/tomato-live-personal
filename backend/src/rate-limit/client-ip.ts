import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export const BFF_SECRET_HEADER = 'x-bff-secret';
export const CLIENT_IP_HEADER = 'x-client-ip';

interface RequestLike {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
}

// Constant time whatever the two strings are: both are reduced to a fixed-size digest first, so neither
// a mismatch position nor a length difference shows in how long the answer takes.
function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

// The address a request is counted against when nobody is signed in.
//
// Normally that is `request.ip`. Behind the frontends' proxy it would be the proxy's own address for
// every visitor, so the proxy may say who the visitor is, but only if it proves it is the proxy: the
// `X-BFF-Secret` header must equal BFF_SHARED_SECRET. Then `X-Client-IP` is used. Anything else (no
// secret configured, no header, a wrong secret, a value that is not an IP address) is quietly ignored and
// `request.ip` stands, so a caller can never pick their own address, and a misbehaving proxy ends up
// sharing a bucket (stricter), never escaping one.
export function callerIp(request: RequestLike, sharedSecret: string | undefined): string {
  const own = String(request.ip);
  if (!sharedSecret) return own;

  const given = request.headers[BFF_SECRET_HEADER];
  if (typeof given !== 'string' || !sameSecret(given, sharedSecret)) return own;

  const claimed = request.headers[CLIENT_IP_HEADER];
  if (typeof claimed !== 'string') return own;
  const address = claimed.trim();
  return isIP(address) !== 0 ? address : own;
}
