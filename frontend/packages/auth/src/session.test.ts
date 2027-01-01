import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppName } from './apps';
import { createSessionHandlers } from './session';
import {
  BACKEND,
  SECRET,
  USER,
  fakeBackend,
  hangingBackend,
  json,
  loginResult,
  makeCtx,
  makeToken,
  setCookie,
} from './test-helpers';

const TOKEN = makeToken();
const CREDENTIALS = { email: 'asha@example.com', password: 'correct horse battery' };

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://app.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function handlers(
  app: AppName,
  answer: Parameters<typeof fakeBackend>[0],
  env: Parameters<typeof makeCtx>[2] = {},
) {
  const backend = fakeBackend(answer);
  return { ...createSessionHandlers(makeCtx(app, backend.fetch, env)), calls: backend.calls };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // expected failures are logged
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/session (sign in)', () => {
  it('signs in: the browser gets the user, the cookie gets the token', async () => {
    const h = handlers('customer', () => json(loginResult(TOKEN, 3600)));
    const response = await h.POST(post('/api/session', CREDENTIALS));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: USER });

    const cookie = setCookie(response);
    expect(cookie).toContain(`tl_customer=${TOKEN}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=3600');
    expect(cookie).not.toContain('Secure');
  });

  it('never puts the token in the body or in any header but Set-Cookie', async () => {
    const h = handlers('customer', () => json(loginResult(TOKEN)));
    const response = await h.POST(post('/api/session', CREDENTIALS));
    expect(await response.clone().text()).not.toContain(TOKEN);
    expect(await response.clone().text()).not.toContain('access_token');
    for (const [name, value] of response.headers) {
      if (name !== 'set-cookie') expect(value, name).not.toContain(TOKEN);
    }
  });

  it('marks the cookie Secure when configured', async () => {
    const h = handlers('customer', () => json(loginResult()), { secureCookie: true });
    expect(setCookie(await h.POST(post('/api/session', CREDENTIALS)))).toContain('Secure');
  });

  it('sets the cookie lifetime to the token’s own, rounded down', async () => {
    const h = handlers('customer', () => json(loginResult(TOKEN, 900.9)));
    expect(setCookie(await h.POST(post('/api/session', CREDENTIALS)))).toContain('Max-Age=900');
  });

  it('calls the backend login with the credentials and no authorisation', async () => {
    const h = handlers('customer', () => json(loginResult()));
    await h.POST(post('/api/session', CREDENTIALS, { authorization: 'Bearer browser-made-up' }));

    expect(h.calls).toHaveLength(1);
    const call = h.calls[0]!;
    expect(call.method).toBe('POST');
    expect(call.url.href).toBe(`${BACKEND}/api/auth/login`);
    expect(JSON.parse(call.body)).toEqual(CREDENTIALS);
    expect(call.headers.get('content-type')).toBe('application/json');
    expect(call.headers.get('authorization')).toBeNull();
    expect(call.headers.get('x-request-id')).toMatch(/^req_/);
  });

  it('passes the visitor’s address to the backend, with the secret that lets it be believed', async () => {
    const h = handlers('customer', () => json(loginResult()), {
      sharedSecret: SECRET,
      trustForwardedFor: true,
    });
    await h.POST(post('/api/session', CREDENTIALS, { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }));
    const headers = h.calls[0]!.headers;
    expect(headers.get('x-bff-secret')).toBe(SECRET);
    expect(headers.get('x-client-ip')).toBe('203.0.113.9');
  });

  it('sends no address when X-Forwarded-For is not trusted, and never the browser’s own headers', async () => {
    const h = handlers('customer', () => json(loginResult()), { sharedSecret: SECRET });
    await h.POST(
      post('/api/session', CREDENTIALS, {
        'x-forwarded-for': '203.0.113.9',
        'x-client-ip': '198.51.100.7',
        'x-bff-secret': 'guess',
      }),
    );
    const headers = h.calls[0]!.headers;
    expect(headers.get('x-client-ip')).toBeNull();
    expect(headers.get('x-bff-secret')).toBe(SECRET); // ours, not the browser's guess
  });

  it('sends neither header when no secret is configured', async () => {
    const h = handlers('customer', () => json(loginResult()), { trustForwardedFor: true });
    await h.POST(post('/api/session', CREDENTIALS, { 'x-forwarded-for': '203.0.113.9' }));
    expect(h.calls[0]!.headers.get('x-bff-secret')).toBeNull();
    expect(h.calls[0]!.headers.get('x-client-ip')).toBeNull();
  });

  it('passes a wrong password through as the backend said it, with no cookie', async () => {
    const body = {
      error: {
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
        request_id: 'req_1',
      },
    };
    const h = handlers('customer', () => json(body, 401, { 'x-request-id': 'req_1' }));
    const response = await h.POST(post('/api/session', CREDENTIALS));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(body);
    expect(response.headers.get('x-request-id')).toBe('req_1');
    expect(setCookie(response)).toBe('');
  });

  it('passes a rate limit through with its Retry-After', async () => {
    const body = {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests',
        details: { retry_after_seconds: 42 },
        request_id: 'req_2',
      },
    };
    const h = handlers('customer', () => json(body, 429, { 'retry-after': '42' }));
    const response = await h.POST(post('/api/session', CREDENTIALS));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    expect(await response.json()).toEqual(body);
  });

  it('turns an error page that is not the backend’s into an error in the backend’s shape', async () => {
    const h = handlers(
      'customer',
      () =>
        new Response('<h1>Bad Gateway</h1>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
    );
    const response = await h.POST(post('/api/session', CREDENTIALS));
    expect(response.status).toBe(502);
    const { error } = (await response.json()) as { error: Record<string, unknown> };
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.request_id).toMatch(/^req_/);
    expect(JSON.stringify(error)).not.toContain('Bad Gateway');
  });

  it('answers 503 when the backend cannot be reached', async () => {
    const h = handlers('customer', () => {
      throw new TypeError('fetch failed');
    });
    const response = await h.POST(post('/api/session', CREDENTIALS));
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'SERVICE_UNAVAILABLE',
    );
    expect(setCookie(response)).toBe('');
  });

  it('answers 503 when the backend does not answer in time, and cancels the call', async () => {
    const backend = hangingBackend();
    const h = createSessionHandlers(makeCtx('customer', backend.fetch, {}, 30));
    const response = await h.POST(post('/api/session', CREDENTIALS));
    expect(response.status).toBe(503);
    expect(backend.calls[0]!.signal?.aborted).toBe(true);
  });

  it.each([
    ['no user', { access_token: TOKEN, expires_in: 3600 }],
    ['no token', { expires_in: 3600, user: USER }],
    ['an empty token', { access_token: '', expires_in: 3600, user: USER }],
    ['no lifetime', { access_token: TOKEN, user: USER }],
    ['a zero lifetime', { access_token: TOKEN, expires_in: 0, user: USER }],
    [
      'a user with an unknown role',
      { access_token: TOKEN, expires_in: 60, user: { ...USER, role: 'X' } },
    ],
    ['a list', [1, 2]],
  ])('refuses a backend answer with %s and sets no cookie', async (_label, answer) => {
    const h = handlers('customer', () => json(answer));
    const response = await h.POST(post('/api/session', CREDENTIALS));
    expect(response.status).toBe(502);
    expect(setCookie(response)).toBe('');
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['a list', '[1]'],
    ['null', 'null'],
    ['an empty body', ''],
    ['a body above the limit', JSON.stringify({ email: 'x'.repeat(70_000) })],
  ])('answers 400 for %s without calling the backend', async (_label, body) => {
    const h = handlers('customer', () => json(loginResult()));
    const response = await h.POST(post('/api/session', body));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('BAD_REQUEST');
    expect(h.calls).toHaveLength(0);
  });

  it('refuses a request from another site before doing anything', async () => {
    const h = handlers('customer', () => json(loginResult()));
    for (const site of ['cross-site', 'same-site']) {
      const response = await h.POST(post('/api/session', CREDENTIALS, { 'sec-fetch-site': site }));
      expect(response.status, site).toBe(403);
      expect(setCookie(response)).toBe('');
    }
    expect(h.calls).toHaveLength(0);
    expect(
      (await h.POST(post('/api/session', CREDENTIALS, { 'sec-fetch-site': 'same-origin' }))).status,
    ).toBe(200);
  });

  it.each(['customer', 'restaurant', 'rider', 'admin'] as const)(
    'names the cookie of the %s app after that app',
    async (app) => {
      const h = handlers(app, () => json(loginResult(TOKEN)));
      expect(setCookie(await h.POST(post('/api/session', CREDENTIALS)))).toContain(`tl_${app}=`);
    },
  );
});

describe('POST /api/session/register', () => {
  const signup = { name: 'Asha', email: 'asha@example.com', password: 'correct horse battery' };

  it('creates the account, signs in, and answers 201 with the user only', async () => {
    const h = handlers('customer', () => json(loginResult(TOKEN), 201));
    const response = await h.register.POST(post('/api/session/register', signup));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ user: USER });
    expect(setCookie(response)).toContain(`tl_customer=${TOKEN}`);
    expect(h.calls[0]!.url.href).toBe(`${BACKEND}/api/auth/register`);
  });

  it('sets the role itself: the app decides, whatever the form sends', async () => {
    const h = handlers('customer', () => json(loginResult(), 201));
    await h.register.POST(post('/api/session/register', { ...signup, role: 'ADMIN' }));
    expect(JSON.parse(h.calls[0]!.body)).toEqual({ ...signup, role: 'CUSTOMER' });
  });

  it.each([
    ['rider', 'RIDER'],
    ['restaurant', 'RESTAURANT'],
  ] as const)('registers a %s as %s', async (app, role) => {
    const restaurant = { name: 'Dosa Corner', lat: 12.9, lng: 77.6 };
    const h = handlers(app, () => json(loginResult(), 201));
    await h.register.POST(
      post('/api/session/register', { ...signup, role: 'CUSTOMER', restaurant }),
    );
    expect(JSON.parse(h.calls[0]!.body)).toEqual({ ...signup, restaurant, role });
  });

  it('does not exist in the admin app: admin accounts come from the backend seed', async () => {
    const h = handlers('admin', () => json(loginResult(), 201));
    const response = await h.register.POST(post('/api/session/register', signup));
    expect(response.status).toBe(404);
    expect(h.calls).toHaveLength(0);
    expect(setCookie(response)).toBe('');
  });

  it('passes a taken email through as the backend said it', async () => {
    const body = {
      error: { code: 'EMAIL_ALREADY_REGISTERED', message: 'taken', request_id: 'req_3' },
    };
    const h = handlers('customer', () => json(body, 409));
    const response = await h.register.POST(post('/api/session/register', signup));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(body);
    expect(setCookie(response)).toBe('');
  });

  it('refuses a request from another site', async () => {
    const h = handlers('customer', () => json(loginResult(), 201));
    const response = await h.register.POST(
      post('/api/session/register', signup, { 'sec-fetch-site': 'cross-site' }),
    );
    expect(response.status).toBe(403);
    expect(h.calls).toHaveLength(0);
  });
});

describe('GET /api/session (who is signed in)', () => {
  const get = (cookie?: string) =>
    new Request('http://app.test/api/session', { headers: cookie ? { cookie } : {} });

  it('answers 401 without asking the backend when there is no cookie', async () => {
    const h = handlers('customer', () => json(USER));
    const response = await h.GET(get());
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'UNAUTHENTICATED',
    );
    expect(h.calls).toHaveLength(0);
  });

  it('asks the backend who the token belongs to and returns the user', async () => {
    const h = handlers('customer', () => json(USER));
    const response = await h.GET(get(`tl_customer=${TOKEN}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: USER });
    expect(response.headers.get('cache-control')).toBe('no-store');

    const call = h.calls[0]!;
    expect(call.method).toBe('GET');
    expect(call.url.href).toBe(`${BACKEND}/api/auth/me`);
    expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('ignores the cookie of another app', async () => {
    const h = handlers('customer', () => json(USER));
    const response = await h.GET(get(`tl_rider=${TOKEN}; tl_admin=${TOKEN}`));
    expect(response.status).toBe(401);
    expect(h.calls).toHaveLength(0);
  });

  it('removes the cookie when the backend no longer accepts the token', async () => {
    const body = {
      error: { code: 'UNAUTHENTICATED', message: 'Token has expired', request_id: 'req_4' },
    };
    const h = handlers('customer', () => json(body, 401));
    const response = await h.GET(get(`tl_customer=${TOKEN}`));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(body);
    expect(setCookie(response)).toMatch(/tl_customer=;/);
    expect(setCookie(response)).toContain('Max-Age=0');
  });

  it('keeps the cookie when the backend fails for another reason', async () => {
    const body = { error: { code: 'INTERNAL_ERROR', message: 'boom', request_id: 'req_5' } };
    const h = handlers('customer', () => json(body, 500));
    const response = await h.GET(get(`tl_customer=${TOKEN}`));
    expect(response.status).toBe(500);
    expect(setCookie(response)).toBe('');
  });

  it('answers 503 when the backend cannot be reached, keeping the cookie', async () => {
    const h = handlers('customer', () => {
      throw new TypeError('fetch failed');
    });
    const response = await h.GET(get(`tl_customer=${TOKEN}`));
    expect(response.status).toBe(503);
    expect(setCookie(response)).toBe('');
  });

  it('refuses a user record it does not understand', async () => {
    const h = handlers('customer', () => json({ id: USER.id }));
    expect((await h.GET(get(`tl_customer=${TOKEN}`))).status).toBe(502);
  });
});

describe('DELETE /api/session (sign out)', () => {
  const del = (headers: Record<string, string> = {}) =>
    new Request('http://app.test/api/session', { method: 'DELETE', headers });

  it('removes the cookie and answers 204, without calling the backend', async () => {
    const h = handlers('rider', () => json({}));
    const response = await h.DELETE(del({ cookie: `tl_rider=${TOKEN}` }));
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(setCookie(response)).toMatch(/tl_rider=;/);
    expect(setCookie(response)).toContain('Max-Age=0');
    expect(setCookie(response)).toContain('HttpOnly');
    expect(h.calls).toHaveLength(0);
  });

  it('also works when nobody was signed in', async () => {
    const h = handlers('customer', () => json({}));
    expect((await h.DELETE(del())).status).toBe(204);
  });

  it('refuses a request from another site, so a page elsewhere cannot sign people out', async () => {
    const h = handlers('customer', () => json({}));
    const response = await h.DELETE(del({ 'sec-fetch-site': 'cross-site' }));
    expect(response.status).toBe(403);
    expect(setCookie(response)).toBe('');
  });
});
