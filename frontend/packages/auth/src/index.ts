import { APPS, type AppName } from './apps';
import { createBackendProxy } from './backend-proxy';
import { createRouteGuard, type GuardOptions } from './guard';
import type { AuthContext } from './http';
import { readServerEnv, type ServerEnv } from './env';
import { createServerApi } from './server';
import { createSessionHandlers } from './session';

export interface AuthOptions {
  /** Which app this is: it decides the role that is let in and the name of the session cookie. */
  app: AppName;
  /** Which pages are open to everyone. */
  guard?: GuardOptions;
  /** For tests: replaces the settings read from the environment. */
  env?: () => ServerEnv;
  /** For tests: replaces `fetch`. */
  fetch?: typeof globalThis.fetch;
  /** How long to wait for the backend to start answering (default 15 seconds). */
  timeoutMs?: number;
}

/**
 * Everything an app needs to sign people in and talk to the backend for them, created once in the
 * app's `src/auth.ts` and used by its route files and its `src/proxy.ts`:
 *
 *   session        GET, POST, DELETE for app/api/session/route.ts
 *   register       POST for app/api/session/register/route.ts (not in the admin app)
 *   backend        GET, POST, PUT, PATCH, DELETE for app/api/backend/[...path]/route.ts
 *   guard          the function for src/proxy.ts
 *   getServerApi   the typed client for server components, with the visitor's token
 *   getUser        the signed-in user or null
 */
export function createAuth(options: AuthOptions) {
  const identity = APPS[options.app];
  const ctx: AuthContext = {
    identity,
    env: options.env ?? (() => readServerEnv()),
    // Looked up on each call, so Next's own `fetch` (which it installs at startup) is the one used.
    fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    timeoutMs: options.timeoutMs ?? 15_000,
  };

  const sessions = createSessionHandlers(ctx);
  const { getServerApi, getUser } = createServerApi(ctx);

  return {
    identity,
    session: { GET: sessions.GET, POST: sessions.POST, DELETE: sessions.DELETE },
    register: sessions.register,
    backend: createBackendProxy(ctx),
    guard: createRouteGuard(identity, options.guard),
    getServerApi,
    getUser,
  };
}

export type Auth = ReturnType<typeof createAuth>;

export { APPS, APP_NAMES, isRole } from './apps';
export type { AppIdentity, AppName, Role, User } from './apps';
export { matchesPath, safeRedirectPath } from './guard';
export type { GuardOptions } from './guard';
export { readServerEnv } from './env';
export type { ServerEnv } from './env';
export { readToken } from './jwt';
export type { TokenClaims, TokenReading } from './jwt';
export { upstreamUrl } from './backend-proxy';
