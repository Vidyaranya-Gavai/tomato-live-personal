import { describe, expect, expectTypeOf, it } from 'vitest';
import { errorFixtures as fixtures } from './__fixtures__';
import { createApiClient, unwrap } from './client';
import { ApiError, isApiError } from './errors';
import { newIdempotencyKey } from './idempotency';

const BASE = 'http://backend.test';
const USER = {
  id: '5f0c1f2e-7d59-4c1a-9a3e-0d5d9a1c2b3f',
  email: 'a@example.com',
  name: 'A',
  role: 'CUSTOMER',
};

/** A fetch that records every request it gets and answers with whatever `answer` returns. */
function fakeFetch(answer: (request: Request) => Response | Promise<Response> = () => json(USER)) {
  const requests: Request[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    requests.push(request.clone());
    return answer(request);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

describe('createApiClient requests', () => {
  it('sends the request to baseUrl plus the path from the OpenAPI document', async () => {
    const { fetch, requests } = fakeFetch();
    const api = createApiClient(BASE, { fetch });
    await api.GET('/api/auth/me');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('GET');
    expect(requests[0]?.url).toBe('http://backend.test/api/auth/me');
  });

  it('ignores a trailing slash on baseUrl', async () => {
    const { fetch, requests } = fakeFetch();
    await createApiClient(`${BASE}/`, { fetch }).GET('/api/auth/me');
    expect(requests[0]?.url).toBe('http://backend.test/api/auth/me');
  });

  it('fills path parameters and the query string', async () => {
    const { fetch, requests } = fakeFetch(() => json([]));
    const api = createApiClient(BASE, { fetch });
    await api.GET('/api/orders/{id}/events', { params: { path: { id: 'abc 1' } } });
    expect(requests[0]?.url).toBe('http://backend.test/api/orders/abc%201/events');
  });

  it('sends the default headers with every request', async () => {
    const { fetch, requests } = fakeFetch();
    const api = createApiClient(BASE, { fetch, headers: { Authorization: 'Bearer token-1' } });
    await api.GET('/api/auth/me');
    await api.GET('/api/auth/me');
    expect(requests.map((r) => r.headers.get('authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-1',
    ]);
  });

  it('sends the Idempotency-Key header and a JSON body', async () => {
    const { fetch, requests } = fakeFetch(() => json({ id: 'x' }, { status: 201 }));
    const api = createApiClient(BASE, { fetch });
    const key = newIdempotencyKey();
    await api.POST('/api/orders', {
      params: { header: { 'Idempotency-Key': key } },
      body: { restaurant_id: USER.id, items: [{ menu_item_id: USER.id, quantity: 2 }] },
    });
    const request = requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.headers.get('idempotency-key')).toBe(key);
    expect(request?.headers.get('content-type')).toContain('application/json');
    expect(await request?.json()).toEqual({
      restaurant_id: USER.id,
      items: [{ menu_item_id: USER.id, quantity: 2 }],
    });
  });

  it('is checked by the compiler against the backend routes', () => {
    // Nothing here runs. `tsc` must accept the valid calls and reject each of the marked ones, and
    // it fails the build if a marked line stops being an error (an unused @ts-expect-error).
    const api = createApiClient(BASE);
    const compileOnly = () => {
      void api.GET('/api/auth/me');
      // @ts-expect-error not a route of the backend
      void api.GET('/api/nope');
      // @ts-expect-error /api/auth/me has no POST
      void api.POST('/api/auth/me');
      // @ts-expect-error the order needs its Idempotency-Key header and a body
      void api.POST('/api/orders');
      // @ts-expect-error the path parameter `id` is required
      void api.GET('/api/orders/{id}/events');
      // @ts-expect-error restaurant_id is required in the body
      void api.POST('/api/orders', { params: { header: { 'Idempotency-Key': 'k' } }, body: {} });
    };
    expect(compileOnly).toBeTypeOf('function');
  });
});

describe('unwrap', () => {
  it('returns the typed data of a success', async () => {
    const { fetch } = fakeFetch();
    const api = createApiClient(BASE, { fetch });
    const me = await unwrap(api.GET('/api/auth/me'));
    expect(me).toEqual(USER);
    expectTypeOf(me.role).toEqualTypeOf<'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN'>();
    expectTypeOf(me.email).toBeString();
  });

  it('returns undefined for a 204', async () => {
    const { fetch } = fakeFetch(() => new Response(null, { status: 204 }));
    const api = createApiClient(BASE, { fetch });
    const result = await unwrap(
      api.DELETE('/api/restaurants/{id}/menu-items/{itemId}', {
        params: { path: { id: USER.id, itemId: USER.id } },
      }),
    );
    expect(result).toBeUndefined();
  });

  it.each(fixtures.map((f) => [f.name, f] as const))(
    'throws an ApiError for the real %s response',
    async (_name, f) => {
      // The client only looks at the response, so any route does for this.
      const { fetch } = fakeFetch(() => json(f.body, { status: f.status, headers: f.headers }));
      const api = createApiClient(BASE, { fetch });
      const error = await unwrap(api.GET('/api/auth/me')).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.code).toBe(f.body.error.code);
      expect(apiError.status).toBe(f.status);
      expect(apiError.request_id).toBe(f.body.error.request_id);
      expect(apiError.message).toBe(f.body.error.message);
    },
  );

  it('throws for an error page that is not JSON', async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response('<h1>Bad Gateway</h1>', {
          status: 502,
          headers: { 'content-type': 'text/html', 'x-request-id': 'req_proxy' },
        }),
    );
    const api = createApiClient(BASE, { fetch });
    const error = (await unwrap(api.GET('/api/auth/me')).catch((e: unknown) => e)) as ApiError;
    expect(isApiError(error)).toBe(true);
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.status).toBe(502);
    expect(error.request_id).toBe('req_proxy');
  });

  it('throws for an error with an empty body', async () => {
    const { fetch } = fakeFetch(() => new Response(null, { status: 503 }));
    const api = createApiClient(BASE, { fetch });
    const error = (await unwrap(api.GET('/api/auth/me')).catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('does not throw by itself: the client hands back the error for the caller to look at', async () => {
    const f = fixtures[1];
    const { fetch } = fakeFetch(() => json(f?.body, { status: 401 }));
    const api = createApiClient(BASE, { fetch });
    const result = await api.GET('/api/auth/me');
    expect(result.response.status).toBe(401);
    expect(result.data).toBeUndefined();
    expect(result.error?.error.code).toBe('INVALID_CREDENTIALS');
  });
});

describe('a request that gets no answer', () => {
  it('throws an ApiError with code NETWORK_ERROR and status 0', async () => {
    const { fetch } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const api = createApiClient(BASE, { fetch });
    const error = (await api.GET('/api/auth/me').catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.status).toBe(0);
    expect(error.request_id).toBeNull();
    expect(error.message).toBe('fetch failed');
  });

  it('throws the same through unwrap', async () => {
    const { fetch } = fakeFetch(() => Promise.reject(new TypeError('offline')));
    const api = createApiClient(BASE, { fetch });
    const error = (await unwrap(api.GET('/api/auth/me')).catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe('NETWORK_ERROR');
  });

  it('does the same with the real fetch when nothing is listening', async () => {
    // Port 1 refuses connections at once, so this is a genuine failed request, not a stand-in.
    const api = createApiClient('http://127.0.0.1:1');
    const error = (await unwrap(api.GET('/api/auth/me')).catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.status).toBe(0);
  });

  it('leaves an abort alone: it is not a failure to report', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    const { fetch } = fakeFetch(() => Promise.reject(abort));
    const api = createApiClient(BASE, { fetch });
    const error = await api.GET('/api/auth/me').catch((e: unknown) => e);
    expect(error).toBe(abort);
    expect(isApiError(error)).toBe(false);
  });
});
