import { isRole, type Role } from './apps';

export interface TokenClaims {
  /** The user's id. */
  sub: string;
  role: Role;
  /** When the token stops being valid, in seconds since 1970. */
  exp: number;
}

export type TokenReading =
  | { state: 'missing' }
  | { state: 'invalid' }
  | { state: 'expired'; claims: TokenClaims }
  | { state: 'valid'; claims: TokenClaims };

const SEGMENT = /^[A-Za-z0-9_-]+$/;

/**
 * Reads the claims of a JWT WITHOUT checking its signature. The signing secret lives only in the
 * backend and must never reach a frontend, so this cannot be a security check: it lets the route
 * guard send someone with no usable session to the sign-in page before the page renders. The
 * backend still verifies the token on every request it receives.
 */
export function readToken(
  token: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): TokenReading {
  if (!token) return { state: 'missing' };

  const parts = token.split('.');
  const payload = parts[1];
  if (parts.length !== 3 || !parts.every((part) => SEGMENT.test(part)) || payload === undefined) {
    return { state: 'invalid' };
  }

  const claims = parseClaims(decodeSegment(payload));
  if (!claims) return { state: 'invalid' };
  return claims.exp <= nowSeconds ? { state: 'expired', claims } : { state: 'valid', claims };
}

function decodeSegment(segment: string): unknown {
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

function parseClaims(value: unknown): TokenClaims | null {
  if (typeof value !== 'object' || value === null) return null;
  const { sub, role, exp } = value as Record<string, unknown>;
  if (typeof sub !== 'string' || sub === '') return null;
  if (!isRole(role)) return null;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return null;
  return { sub, role, exp };
}
