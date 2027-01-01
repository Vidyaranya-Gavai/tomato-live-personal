import { ApiError } from '@tomato/api';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { getSessionUser, register, signIn, signOut, type RegisterBody } from './client';
import { USER, json } from './test-helpers';

function fakeFetch(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return answer(String(input), init);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const credentials = { email: 'asha@example.com', password: 'correct horse battery' };

describe('signIn', () => {
  it('posts the credentials to this app’s session route and returns the user', async () => {
    const { fetch, calls } = fakeFetch(() => json({ user: USER }));
    expect(await signIn(credentials, fetch)).toEqual(USER);

    expect(calls[0]!.url).toBe('/api/session');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.credentials).toBe('same-origin');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(credentials);
    expect(new Headers(calls[0]!.init.headers).get('content-type')).toBe('application/json');
  });

  it('throws the backend’s error as an ApiError, with its code and request id', async () => {
    const body = {
      error: {
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
        request_id: 'req_1',
      },
    };
    const { fetch } = fakeFetch(() => json(body, 401));
    const error = (await signIn(credentials, fetch).catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('INVALID_CREDENTIALS');
    expect(error.status).toBe(401);
    expect(error.request_id).toBe('req_1');
    expect(error.userMessage).toBe('The email or the password is not right.');
  });

  it('tells a rate limit how long to wait', async () => {
    const body = {
      error: {
        code: 'RATE_LIMITED',
        message: 'x',
        details: { retry_after_seconds: 30 },
        request_id: 'r',
      },
    };
    const { fetch } = fakeFetch(() => json(body, 429, { 'retry-after': '30' }));
    const error = (await signIn(credentials, fetch).catch((e: unknown) => e)) as ApiError;
    expect(error.retryAfterSeconds).toBe(30);
  });

  it('throws NETWORK_ERROR when the request gets no answer', async () => {
    const { fetch } = fakeFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    const error = (await signIn(credentials, fetch).catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.status).toBe(0);
  });

  it('throws for an error page that is not JSON', async () => {
    const { fetch } = fakeFetch(() => new Response('<h1>Bad gateway</h1>', { status: 502 }));
    const error = (await signIn(credentials, fetch).catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe('INTERNAL_ERROR');
  });
});

describe('register', () => {
  it('posts to the register route without a role and returns the user', async () => {
    const { fetch, calls } = fakeFetch(() => json({ user: USER }, 201));
    expect(await register({ name: 'Asha', ...credentials }, fetch)).toEqual(USER);
    expect(calls[0]!.url).toBe('/api/session/register');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ name: 'Asha', ...credentials });
  });

  it('types the form fields of each role, without the role itself', () => {
    expectTypeOf<RegisterBody>().toMatchTypeOf<{ name: string; email: string; password: string }>();
    // @ts-expect-error the role is the app's to set
    const withRole: RegisterBody = { name: 'A', email: 'a@b.c', password: 'x', role: 'CUSTOMER' };
    expect(withRole).toBeDefined();
  });
});

describe('signOut', () => {
  it('sends DELETE and resolves when the answer is 204 with no body', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 204 }));
    await expect(signOut(fetch)).resolves.toBeUndefined();
    expect(calls[0]!.url).toBe('/api/session');
    expect(calls[0]!.init.method).toBe('DELETE');
    expect(calls[0]!.init.body).toBeNull();
  });

  it('throws when it is refused', async () => {
    const body = { error: { code: 'FORBIDDEN', message: 'x', request_id: 'r' } };
    const { fetch } = fakeFetch(() => json(body, 403));
    await expect(signOut(fetch)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('getSessionUser', () => {
  it('returns the user', async () => {
    const { fetch, calls } = fakeFetch(() => json({ user: USER }));
    expect(await getSessionUser(fetch)).toEqual(USER);
    expect(calls[0]!.init.method).toBe('GET');
  });

  it('returns null when nobody is signed in, but throws for any other failure', async () => {
    const unauthenticated = { error: { code: 'UNAUTHENTICATED', message: 'x', request_id: 'r' } };
    expect(await getSessionUser(fakeFetch(() => json(unauthenticated, 401)).fetch)).toBeNull();

    const down = { error: { code: 'SERVICE_UNAVAILABLE', message: 'x', request_id: 'r' } };
    await expect(getSessionUser(fakeFetch(() => json(down, 503)).fetch)).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });
});
