import { cookies } from 'next/headers';
import { createApiClient, type ApiClient } from '@tomato/api';
import type { User } from './apps';
import type { AuthContext } from './http';
import { readToken } from './jwt';

/**
 * Server components and server actions call the backend themselves, with the visitor's token from
 * the cookie. `getServerApi()` is the typed client from `@tomato/api` with that token (and the
 * shared secret) on every request; `getUser()` is the one call nearly every page makes.
 */
export function createServerApi(ctx: AuthContext) {
  async function tokenOfVisitor(): Promise<string | undefined> {
    return (await cookies()).get(ctx.identity.cookieName)?.value;
  }

  async function getServerApi(): Promise<ApiClient> {
    const env = ctx.env();
    const token = await tokenOfVisitor();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (env.sharedSecret) headers['X-BFF-Secret'] = env.sharedSecret;
    return createApiClient(env.backendUrl, { headers, fetch: ctx.fetch });
  }

  /**
   * The signed-in user, or null when there is no session, the token has expired or the backend no
   * longer accepts it. Any other failure (the backend is down) throws, for the error page to show,
   * because "nobody is signed in" would be a wrong thing to claim then.
   */
  async function getUser(): Promise<User | null> {
    const token = await tokenOfVisitor();
    if (readToken(token).state !== 'valid') return null;

    const api = await getServerApi();
    const { data, response } = await api.GET('/api/auth/me');
    if (response.status === 401) return null;
    if (!response.ok || !data)
      throw new Error(`The backend answered ${response.status} for /api/auth/me`);
    return data;
  }

  return { getServerApi, getUser };
}
