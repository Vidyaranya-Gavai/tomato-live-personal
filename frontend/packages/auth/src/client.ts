// Browser side: small functions for the sign-in forms, calling this app's own `/api/session`
// routes. Safe to import from client components (nothing here touches Next or the token, which the
// browser never sees). Every failure throws an `ApiError`, the same as calls made with `@tomato/api`.
import { ApiError, parseApiError, type paths } from '@tomato/api';
import type { User } from './apps';

type Json = paths['/api/auth/login']['post']['requestBody']['content']['application/json'];
export type SignInBody = Json;

type RegisterJson =
  paths['/api/auth/register']['post']['requestBody']['content']['application/json'];
type WithoutRole<T> = T extends unknown ? Omit<T, 'role'> : never;
/** The fields of a registration without `role`: the app decides the role, not the form. */
export type RegisterBody = WithoutRole<RegisterJson>;

export const SESSION_PATH = '/api/session';
export const REGISTER_PATH = '/api/session/register';

type Fetch = typeof globalThis.fetch;

/** Signs in and returns the user. The session cookie is set by the response. */
export async function signIn(body: SignInBody, fetchFn: Fetch = defaultFetch): Promise<User> {
  return (await call(fetchFn, SESSION_PATH, 'POST', body)).user;
}

/** Creates an account of this app's role, signs in, and returns the user. */
export async function register(body: RegisterBody, fetchFn: Fetch = defaultFetch): Promise<User> {
  return (await call(fetchFn, REGISTER_PATH, 'POST', body)).user;
}

/** Ends the session (the cookie is removed). */
export async function signOut(fetchFn: Fetch = defaultFetch): Promise<void> {
  await call(fetchFn, SESSION_PATH, 'DELETE');
}

/** The signed-in user, or null when nobody is signed in. Other failures throw. */
export async function getSessionUser(fetchFn: Fetch = defaultFetch): Promise<User | null> {
  try {
    return (await call(fetchFn, SESSION_PATH, 'GET')).user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

const defaultFetch: Fetch = (input, init) => globalThis.fetch(input, init);

async function call(
  fetchFn: Fetch,
  path: string,
  method: string,
  body?: unknown,
): Promise<{ user: User }> {
  let response: Response;
  try {
    response = await fetchFn(path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (error) {
    throw new ApiError({
      code: 'NETWORK_ERROR',
      message: error instanceof Error ? error.message : 'Network request failed',
      status: 0,
    });
  }

  const parsed: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw parseApiError(response.status, parsed, response.headers);
  // 204 (sign-out) has no body; the others carry { user }.
  return (parsed ?? {}) as { user: User };
}
