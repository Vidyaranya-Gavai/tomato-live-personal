import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppName } from './apps';
import { createBackendProxy, upstreamUrl } from './backend-proxy';
import {
  BACKEND,
  SECRET,
  fakeBackend,
  hangingBackend,
  json,
  makeCtx,
  makeToken,
  setCookie,
} from './test-helpers';

const TOKEN = makeToken();

function setup(
  answer: Parameters<typeof fakeBackend>[0],
  options: { app?: AppName; env?: Parameters<typeof makeCtx>[2]; timeoutMs?: number } = {},
) {
  const backend = fakeBackend(answer);
  const proxy = createBackendProxy(
    makeCtx(options.app ?? 'customer', backend.fetch, options.env, options.timeoutMs),
  );
  return { proxy, calls: backend.calls };
}

function call(
  proxy: ReturnType<typeof createBackendProxy>,
  path: string[],
  init: RequestInit & { search?: string } = {},
) {
  const { search = '', ...rest } = init;
  // A browser sends each segment encoded; Next hands the handler the decoded ones.
  const request = new Request(
    `http://app.test/api/backend/${path.map(encodeURIComponent).join('/')}${search}`,
    rest,
  );
  const handler = proxy[(rest.method ?? 'GET').toUpperCase() as 'GET'];
  return handler(request, { params: Promise.resolve({ path }) });
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('what goes to the backend', () => {
  it('forwards the method, the path, the query, the body and the headers that matter', async () => {
    const { proxy, calls } = setup(() => json({ id: 'o1' }, 201));
    const order = JSON.stringify({
      restaurant_id: 'r1',
      items: [{ name: 'Dosa', quantity: 2, price: 90 }],
    });

    const response = await call(proxy, ['api', 'orders'], {
      method: 'POST',
      search: '?dry=1&x=a%20b',
      body: order,
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'key-123',
        'x-request-id': 'req_from_browser',
        accept: 'application/json',
        cookie: `tl_customer=${TOKEN}`,
      },
    });

    expect(response.status).toBe(201);
    const upstream = calls[0]!;
    expect(upstream.method).toBe('POST');
    expect(upstream.url.href).toBe(`${BACKEND}/api/orders?dry=1&x=a%20b`);
    expect(upstream.body).toBe(order);
    expect(upstream.headers.get('content-type')).toBe('application/json');
    expect(upstream.headers.get('idempotency-key')).toBe('key-123');
    expect(upstream.headers.get('x-request-id')).toBe('req_from_browser');
    expect(upstream.headers.get('accept')).toBe('application/json');
    expect(upstream.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it.each(['PUT', 'PATCH', 'DELETE'])('forwards %s', async (method) => {
    const { proxy, calls } = setup(() => json({}));
    await call(proxy, ['api', 'restaurants', 'r1', 'menu-items', 'm1'], {
      method,
      body: method === 'DELETE' ? null : '{"a":1}',
    });
    expect(calls[0]!.method).toBe(method);
    expect(calls[0]!.url.pathname).toBe('/api/restaurants/r1/menu-items/m1');
  });

  it('sends no body for a GET, and none when a POST has none', async () => {
    const { proxy, calls } = setup(() => json({}));
    await call(proxy, ['api', 'orders']);
    await call(proxy, ['api', 'orders', 'o1', 'status'], { method: 'POST' });
    expect(calls.map((c) => c.body)).toEqual(['', '']);
  });

  it('drops everything else the browser sent, and anything it made up for the backend to trust', async () => {
    const { proxy, calls } = setup(() => json({}), { env: { sharedSecret: SECRET } });
    await call(proxy, ['api', 'orders'], {
      headers: {
        cookie: `tl_customer=${TOKEN}; other=1`,
        authorization: 'Bearer made-up-by-the-browser',
        'x-bff-secret': 'guess',
        'x-client-ip': '198.51.100.7',
        'x-forwarded-for': '198.51.100.7',
        'x-forwarded-host': 'evil.example',
        origin: 'http://app.test',
        referer: 'http://app.test/page',
        'user-agent': 'Mozilla/5.0',
        'accept-language': 'en',
        'proxy-authorization': 'Basic abc',
        'x-anything': 'else',
      },
    });
    const sent = [...calls[0]!.headers.keys()].sort();
    expect(sent).toEqual(['authorization', 'x-bff-secret', 'x-request-id']);
    expect(calls[0]!.headers.get('authorization')).toBe(`Bearer ${TOKEN}`); // from the cookie
    expect(calls[0]!.headers.get('x-bff-secret')).toBe(SECRET); // from our settings
    expect(calls[0]!.headers.get('cookie')).toBeNull();
  });

  it('sends no Authorization at all when there is no session, even if the browser sent one', async () => {
    const { proxy, calls } = setup(() => json({}));
    await call(proxy, ['api', 'restaurants'], { headers: { authorization: 'Bearer made-up' } });
    expect(calls[0]!.headers.get('authorization')).toBeNull();
  });

  it('uses only this app’s own cookie', async () => {
    const { proxy, calls } = setup(() => json({}), { app: 'rider' });
    await call(proxy, ['api', 'orders'], {
      headers: { cookie: `tl_customer=${makeToken({ sub: 'c' })}; tl_rider=${TOKEN}` },
    });
    expect(calls[0]!.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    await call(proxy, ['api', 'orders'], { headers: { cookie: `tl_customer=${TOKEN}` } });
    expect(calls[1]!.headers.get('authorization')).toBeNull();
  });

  it('passes the visitor’s address with the secret only when X-Forwarded-For is trusted', async () => {
    const trusted = setup(() => json({}), {
      env: { sharedSecret: SECRET, trustForwardedFor: true },
    });
    await call(trusted.proxy, ['api', 'orders'], {
      headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' },
    });
    expect(trusted.calls[0]!.headers.get('x-client-ip')).toBe('203.0.113.9');

    const untrusted = setup(() => json({}), { env: { sharedSecret: SECRET } });
    await call(untrusted.proxy, ['api', 'orders'], {
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    expect(untrusted.calls[0]!.headers.get('x-client-ip')).toBeNull();

    const noSecret = setup(() => json({}), { env: { trustForwardedFor: true } });
    await call(noSecret.proxy, ['api', 'orders'], {
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    expect(noSecret.calls[0]!.headers.get('x-client-ip')).toBeNull();
    expect(noSecret.calls[0]!.headers.get('x-bff-secret')).toBeNull();
  });

  it('makes a request id when the browser gave none, or a bad one', async () => {
    const { proxy, calls } = setup(() => json({}));
    await call(proxy, ['api', 'orders']);
    await call(proxy, ['api', 'orders'], { headers: { 'x-request-id': 'has a space' } });
    expect(calls[0]!.headers.get('x-request-id')).toMatch(/^req_[0-9a-f]{16}$/);
    expect(calls[1]!.headers.get('x-request-id')).toMatch(/^req_[0-9a-f]{16}$/);
  });

  it('does not follow a redirect from the backend', async () => {
    const seen: unknown[] = [];
    const backend = fakeBackend(() => json({}));
    const proxy = createBackendProxy(
      makeCtx('customer', ((input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(init?.redirect);
        return backend.fetch(input, init);
      }) as typeof fetch),
    );
    await call(proxy, ['api', 'orders']);
    expect(seen).toEqual(['manual']);
  });
});

describe('which addresses are allowed', () => {
  it.each([
    ['nothing', []],
    ['the health route', ['health']],
    ['the docs', ['docs-json']],
    ['a path that does not start with api', ['orders']],
    ['a path that starts with API in capitals', ['API', 'orders']],
    ['a dot segment', ['api', '.', 'orders']],
    ['a parent segment', ['api', '..', 'health']],
    ['an empty segment', ['api', '', 'orders']],
    ['a slash inside a segment', ['api', 'a/b']],
    ['a backslash inside a segment', ['api', 'a\\b']],
    ['a control character', ['api', 'a\u0000b']],
    ['the payment webhook', ['api', 'payments', 'webhook']],
    ['the payment webhook in other capitals', ['api', 'Payments', 'WebHook']],
    ['below the payment webhook', ['api', 'payments', 'webhook', 'x']],
    ['the eval routes', ['api', 'eval', 'actors']],
    ['the eval routes in capitals', ['api', 'EVAL']],
  ])('refuses %s with a 404 and never calls the backend', async (_label, path) => {
    const { proxy, calls } = setup(() => json({}));
    // The route file always gives the handler its segments, so pass them in as Next would.
    const response = await proxy.GET(new Request('http://app.test/api/backend/x'), {
      params: Promise.resolve({ path }),
    });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    expect(calls).toHaveLength(0);
  });

  it('keeps whatever a segment contains inside its own path segment', async () => {
    const { proxy, calls } = setup(() => json({}));
    await call(proxy, ['api', 'orders', 'a b', 'track?x=1#y', '@evil.example.com', '%2e%2e']);
    const url = calls[0]!.url;
    expect(url.host).toBe('backend.test');
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
    expect(url.pathname).toBe('/api/orders/a%20b/track%3Fx%3D1%23y/%40evil.example.com/%252e%252e');
  });

  it('builds the address from segments (unit)', () => {
    expect(upstreamUrl(BACKEND, ['api', 'orders', 'o1'], '?a=1')?.href).toBe(
      `${BACKEND}/api/orders/o1?a=1`,
    );
    expect(upstreamUrl(BACKEND, ['api'], '')?.href).toBe(`${BACKEND}/api`);
    expect(upstreamUrl(BACKEND, ['http:', '', 'evil.example.com'], '')).toBeNull();
    expect(upstreamUrl(BACKEND, ['api', '..'], '')).toBeNull();
    expect(upstreamUrl(BACKEND, [], '')).toBeNull();
  });
});

describe('what comes back', () => {
  it('returns the status, the body and the headers that matter', async () => {
    const { proxy } = setup(() =>
      json({ id: 'o1' }, 200, {
        'x-request-id': 'req_up',
        'idempotent-replayed': 'true',
        'retry-after': '3',
        'cache-control': 'private, max-age=5',
      }),
    );
    const response = await call(proxy, ['api', 'orders', 'o1']);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: 'o1' });
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('x-request-id')).toBe('req_up');
    expect(response.headers.get('idempotent-replayed')).toBe('true');
    expect(response.headers.get('retry-after')).toBe('3');
    expect(response.headers.get('cache-control')).toBe('private, max-age=5');
  });

  it('keeps the browser from caching an answer the backend did not mark cacheable', async () => {
    const { proxy } = setup(() => json({}));
    expect((await call(proxy, ['api', 'orders'])).headers.get('cache-control')).toBe('no-store');
  });

  it('drops the headers that belong to the backend’s connection or that it must not set here', async () => {
    const { proxy } = setup(
      () =>
        new Response('{}', {
          headers: {
            'content-type': 'application/json',
            'set-cookie': 'evil=1; Path=/',
            'content-encoding': 'gzip',
            'content-length': '999',
            'transfer-encoding': 'chunked',
            'www-authenticate': 'Bearer',
            'x-powered-by': 'Express',
            location: 'http://elsewhere.example',
          },
        }),
    );
    const response = await call(proxy, ['api', 'orders']);
    const names = [...response.headers.keys()];
    for (const dropped of [
      'set-cookie',
      'content-encoding',
      'transfer-encoding',
      'www-authenticate',
      'x-powered-by',
      'location',
    ]) {
      expect(names, dropped).not.toContain(dropped);
    }
    expect(response.headers.get('content-length')).not.toBe('999');
  });

  it('passes an error body through with its status, and adds a request id if it had none', async () => {
    const body = { error: { code: 'NOT_FOUND', message: 'no', request_id: 'req_9' } };
    const { proxy } = setup(() => json(body, 404));
    const response = await call(proxy, ['api', 'orders', 'missing']);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(body);
    expect(response.headers.get('x-request-id')).toMatch(/^req_/);
  });

  it('answers 204 without a body', async () => {
    const { proxy } = setup(() => new Response(null, { status: 204 }));
    const response = await call(proxy, ['api', 'riders', 'r1', 'location'], {
      method: 'POST',
      body: '{}',
    });
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it('removes the cookie when the backend says 401, and only then', async () => {
    const body = {
      error: { code: 'UNAUTHENTICATED', message: 'Token has expired', request_id: 'req_7' },
    };
    const expired = setup(() => json(body, 401));
    const response = await call(expired.proxy, ['api', 'orders'], {
      headers: { cookie: `tl_customer=${TOKEN}` },
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(body);
    expect(setCookie(response)).toMatch(/^tl_customer=;/);
    expect(setCookie(response)).toContain('Max-Age=0');

    for (const status of [200, 403, 404, 409, 500]) {
      const other = setup(() => json({}, status));
      expect(setCookie(await call(other.proxy, ['api', 'orders'])), String(status)).toBe('');
    }
  });

  it('clears the cookie of its own app, by that app’s name', async () => {
    const { proxy } = setup(() => json({}, 401), { app: 'admin' });
    expect(setCookie(await call(proxy, ['api', 'admin', 'overview']))).toMatch(/^tl_admin=;/);
  });
});

describe('live streams', () => {
  /** An event stream the test controls: it sends when told to and records if it was cancelled. */
  function eventStream() {
    const state = { cancelled: false };
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      cancel() {
        state.cancelled = true;
      },
    });
    return {
      state,
      body,
      send: (text: string) => controller.enqueue(encoder.encode(text)),
      end: () => controller.close(),
    };
  }

  const sseHeaders = {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
  };

  it('passes events on as they arrive, without waiting for the stream to end', async () => {
    const stream = eventStream();
    const { proxy, calls } = setup(() => new Response(stream.body, { headers: sseHeaders }));

    const response = await call(proxy, ['api', 'orders', 'o1', 'track'], {
      headers: {
        accept: 'text/event-stream',
        'last-event-id': '7',
        cookie: `tl_customer=${TOKEN}`,
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(calls[0]!.headers.get('accept')).toBe('text/event-stream');
    expect(calls[0]!.headers.get('last-event-id')).toBe('7');
    expect(calls[0]!.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();

    stream.send('event: snapshot\ndata: {"status":"PLACED"}\n\n');
    const first = await reader.read(); // the backend has not ended: this must not wait for that
    expect(decoder.decode(first.value)).toBe('event: snapshot\ndata: {"status":"PLACED"}\n\n');

    stream.send('event: status\ndata: {"status":"ACCEPTED"}\n\n');
    const second = await reader.read();
    expect(decoder.decode(second.value)).toContain('ACCEPTED');

    stream.end();
    expect((await reader.read()).done).toBe(true);
  });

  it('makes the stream uncacheable even if the backend forgot to', async () => {
    const stream = eventStream();
    const { proxy } = setup(
      () => new Response(stream.body, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const response = await call(proxy, ['api', 'orders', 'o1', 'track']);
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
    await response.body!.cancel();
  });

  it('stops the backend’s stream when the visitor closes theirs', async () => {
    const stream = eventStream();
    const { proxy } = setup(() => new Response(stream.body, { headers: sseHeaders }));
    const response = await call(proxy, ['api', 'orders', 'o1', 'track']);
    stream.send('event: snapshot\ndata: {}\n\n');
    const reader = response.body!.getReader();
    await reader.read();

    await reader.cancel(); // what happens when the tab closes or the EventSource is closed
    expect(stream.state.cancelled).toBe(true);
  });

  it('cancels the call to the backend when the visitor’s request is aborted mid-stream', async () => {
    const stream = eventStream();
    const { proxy, calls } = setup(() => new Response(stream.body, { headers: sseHeaders }));
    const abort = new AbortController();
    const response = await call(proxy, ['api', 'orders', 'o1', 'track'], { signal: abort.signal });
    expect(calls[0]!.signal?.aborted).toBe(false);

    abort.abort();
    expect(calls[0]!.signal?.aborted).toBe(true);
    await response.body!.cancel().catch(() => undefined);
  });

  it('gives up quietly when the visitor has gone before the backend answered', async () => {
    const backend = hangingBackend();
    const proxy = createBackendProxy(makeCtx('customer', backend.fetch));
    const abort = new AbortController();
    const pending = call(proxy, ['api', 'orders', 'o1', 'track'], { signal: abort.signal });
    await vi.waitFor(() => expect(backend.calls).toHaveLength(1));
    abort.abort();
    const response = await pending;
    expect(response.status).toBe(499);
    expect(backend.calls[0]!.signal?.aborted).toBe(true);
  });

  it('does not time a stream out once it has started: the wait is for the first byte only', async () => {
    const stream = eventStream();
    const { proxy } = setup(() => new Response(stream.body, { headers: sseHeaders }), {
      timeoutMs: 40,
    });
    const response = await call(proxy, ['api', 'orders', 'o1', 'track']);
    await new Promise((resolve) => setTimeout(resolve, 120)); // well past the timeout
    stream.send('event: snapshot\ndata: {}\n\n');
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('snapshot');
    expect(stream.state.cancelled).toBe(false);
    await reader.cancel();
  });
});

describe('when things go wrong', () => {
  it('answers 503 in the backend’s error shape when the backend cannot be reached', async () => {
    const { proxy } = setup(() => {
      throw new TypeError('fetch failed');
    });
    const response = await call(proxy, ['api', 'orders']);
    expect(response.status).toBe(503);
    const { error } = (await response.json()) as { error: Record<string, string> };
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
    expect(error.request_id).toBe(response.headers.get('x-request-id'));
    expect(JSON.stringify(error)).not.toContain('fetch failed'); // no internals for the browser
  });

  it('answers 503 and cancels the call when the backend does not answer in time', async () => {
    const backend = hangingBackend();
    const proxy = createBackendProxy(makeCtx('customer', backend.fetch, {}, 30));
    const response = await call(proxy, ['api', 'orders']);
    expect(response.status).toBe(503);
    expect(backend.calls[0]!.signal?.aborted).toBe(true);
  });

  it('refuses a body above 1 MiB, declared or not, without calling the backend', async () => {
    const { proxy, calls } = setup(() => json({}));
    const big = 'x'.repeat(1024 * 1024 + 1);
    const declared = await call(proxy, ['api', 'orders'], {
      method: 'POST',
      body: '{}',
      headers: { 'content-length': String(big.length) },
    });
    const streamed = await call(proxy, ['api', 'orders'], { method: 'POST', body: big });
    for (const response of [declared, streamed]) {
      expect(response.status).toBe(413);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'PAYLOAD_TOO_LARGE',
      );
    }
    expect(calls).toHaveLength(0);
  });

  it('refuses a write from another site, but lets a read through', async () => {
    const { proxy, calls } = setup(() => json({}));
    for (const site of ['cross-site', 'same-site']) {
      const response = await call(proxy, ['api', 'orders'], {
        method: 'POST',
        body: '{}',
        headers: { 'sec-fetch-site': site },
      });
      expect(response.status, site).toBe(403);
    }
    expect(calls).toHaveLength(0);
    expect(
      (await call(proxy, ['api', 'orders'], { headers: { 'sec-fetch-site': 'cross-site' } }))
        .status,
    ).toBe(200);
    expect(
      (
        await call(proxy, ['api', 'orders'], {
          method: 'POST',
          body: '{}',
          headers: { 'sec-fetch-site': 'same-origin' },
        })
      ).status,
    ).toBe(200);
  });
});
