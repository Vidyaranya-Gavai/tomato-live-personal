// Helpers for the tests only: a fake backend that records what it is asked, and tokens to sign in with.
import { APPS, type AppName } from './apps';
import type { ServerEnv } from './env';
import type { AuthContext } from './http';

export const BACKEND = 'http://backend.test';
export const SECRET = 's3cret-'.repeat(6); // 42 characters

export const USER = {
  id: '5f0c1f2e-7d59-4c1a-9a3e-0d5d9a1c2b3f',
  role: 'CUSTOMER',
  name: 'Asha',
  email: 'asha@example.com',
} as const;

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A JWT shaped like the backend's, with a signature nobody can verify (the guard never does). */
export function makeToken(
  claims: { sub?: string; role?: string; exp?: number } = {},
  now = Math.floor(Date.now() / 1000),
): string {
  const payload = { sub: USER.id, role: 'CUSTOMER', iat: now, exp: now + 3600, ...claims };
  return `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url(payload)}.c2lnbmF0dXJl`;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function loginResult(token = makeToken(), expiresIn = 3600) {
  return { access_token: token, token_type: 'Bearer', expires_in: expiresIn, user: USER };
}

export interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: string;
  signal: AbortSignal | undefined;
}

/** A `fetch` that records each call and answers it with whatever `answer` returns. */
export function fakeBackend(answer: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // Our own code calls fetch(url, init); the typed client (openapi-fetch) calls fetch(request).
    const call: Call =
      input instanceof Request
        ? {
            url: new URL(input.url),
            method: input.method,
            headers: new Headers(input.headers),
            body: await input.clone().text(),
            signal: input.signal,
          }
        : {
            url: new URL(String(input)),
            method: init?.method ?? 'GET',
            headers: new Headers(init?.headers),
            body:
              init?.body === undefined || init.body === null
                ? ''
                : Buffer.from(init.body as Uint8Array | string).toString(),
            signal: init?.signal ?? undefined,
          };
    calls.push(call);
    return answer(call, calls.length - 1);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

/** A `fetch` that never answers by itself: it fails only when the call is cancelled. */
export function hangingBackend() {
  return fakeBackend(
    (call) =>
      new Promise<Response>((_resolve, reject) => {
        call.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        );
      }),
  );
}

export function makeCtx(
  app: AppName,
  fetch: typeof globalThis.fetch,
  env: Partial<ServerEnv> = {},
  timeoutMs = 2000,
): AuthContext {
  return {
    identity: APPS[app],
    fetch,
    timeoutMs,
    env: () => ({
      backendUrl: BACKEND,
      sharedSecret: undefined,
      secureCookie: false,
      trustForwardedFor: false,
      ...env,
    }),
  };
}

/** The Set-Cookie header of a response as one string (there is at most one cookie per response here). */
export function setCookie(response: Response): string {
  return response.headers.get('set-cookie') ?? '';
}
