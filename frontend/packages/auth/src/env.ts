export interface ServerEnv {
  /** The backend's address with nothing after it: its paths already start with `/api`. */
  backendUrl: string;
  /** Proves to the backend that a request comes from one of our apps (see `X-BFF-Secret`). */
  sharedSecret: string | undefined;
  /** Whether the session cookie is marked Secure (https only). */
  secureCookie: boolean;
  /** Whether the first `X-Forwarded-For` address is the visitor's, and so may be passed on. */
  trustForwardedFor: boolean;
}

/**
 * The server-side settings, read from the environment when a request arrives (not when the module
 * loads, so `next build` works without them). A mistake fails with a message that says what to fix.
 *
 *   BACKEND_URL            required, e.g. http://127.0.0.1:3000, with no path after it
 *   BFF_SHARED_SECRET      optional, at least 32 characters, the same value as the backend's
 *   SESSION_COOKIE_SECURE  "true" or "false"; default: true in production, false otherwise
 *   TRUST_FORWARDED_FOR    "true" when a proxy you control sets X-Forwarded-For; always on Vercel
 */
export function readServerEnv(env: NodeJS.ProcessEnv = process.env): ServerEnv {
  const raw = env.BACKEND_URL?.trim();
  if (!raw) {
    throw new Error('BACKEND_URL is not set. Copy frontend/.env.example to frontend/.env.local.');
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`BACKEND_URL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('BACKEND_URL must start with http:// or https://');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(
      'BACKEND_URL must be the address only, with no path: the API paths already start with /api. ' +
        `Use ${url.origin}, not ${raw}.`,
    );
  }

  const sharedSecret = env.BFF_SHARED_SECRET?.trim() || undefined;
  if (sharedSecret !== undefined && sharedSecret.length < 32) {
    throw new Error(
      'BFF_SHARED_SECRET must be at least 32 characters, the same rule as the backend (it would be ' +
        'refused there, and every sign-in would lose its visitor address).',
    );
  }

  return {
    backendUrl: url.origin,
    sharedSecret,
    secureCookie:
      env.SESSION_COOKIE_SECURE === undefined
        ? env.NODE_ENV === 'production'
        : env.SESSION_COOKIE_SECURE === 'true',
    trustForwardedFor: env.TRUST_FORWARDED_FOR === 'true' || env.VERCEL === '1',
  };
}
