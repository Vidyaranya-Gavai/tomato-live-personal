import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerApi } from './server';
import { SECRET, USER, fakeBackend, json, makeCtx, makeToken } from './test-helpers';

// `cookies()` only works inside a request, so the tests stand in for it.
const jar = vi.hoisted(() => ({ values: {} as Record<string, string> }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name in jar.values ? { name, value: jar.values[name] } : undefined),
  }),
}));

const TOKEN = makeToken();

function setup(answer: Parameters<typeof fakeBackend>[0], env: Parameters<typeof makeCtx>[2] = {}) {
  const backend = fakeBackend(answer);
  return { ...createServerApi(makeCtx('customer', backend.fetch, env)), calls: backend.calls };
}

beforeEach(() => {
  jar.values = {};
});

describe('getServerApi', () => {
  it('sends the visitor’s token, and the shared secret, with every request', async () => {
    jar.values = { tl_customer: TOKEN };
    const { getServerApi, calls } = setup(() => json(USER), { sharedSecret: SECRET });
    const api = await getServerApi();
    await api.GET('/api/auth/me');
    await api.GET('/api/auth/me');

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url.href).toBe('http://backend.test/api/auth/me');
      expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(call.headers.get('x-bff-secret')).toBe(SECRET);
    }
  });

  it('sends no Authorization when nobody is signed in, and ignores another app’s cookie', async () => {
    jar.values = { tl_rider: TOKEN, tl_admin: TOKEN };
    const { getServerApi, calls } = setup(() => json(USER));
    await (await getServerApi()).GET('/api/auth/me');
    expect(calls[0]!.headers.get('authorization')).toBeNull();
    expect(calls[0]!.headers.get('x-bff-secret')).toBeNull();
  });
});

describe('getUser', () => {
  it('returns the user the backend names', async () => {
    jar.values = { tl_customer: TOKEN };
    const { getUser, calls } = setup(() => json(USER));
    expect(await getUser()).toEqual(USER);
    expect(calls).toHaveLength(1);
  });

  it('returns null without calling the backend when there is no cookie, or the token has expired', async () => {
    const { getUser, calls } = setup(() => json(USER));
    expect(await getUser()).toBeNull();
    jar.values = { tl_customer: makeToken({ exp: Math.floor(Date.now() / 1000) - 5 }) };
    expect(await getUser()).toBeNull();
    jar.values = { tl_customer: 'garbage' };
    expect(await getUser()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('returns null when the backend no longer accepts the token', async () => {
    jar.values = { tl_customer: TOKEN };
    const { getUser } = setup(() =>
      json(
        { error: { code: 'UNAUTHENTICATED', message: 'Invalid token', request_id: 'req_1' } },
        401,
      ),
    );
    expect(await getUser()).toBeNull();
  });

  it('throws when the backend fails, rather than claim nobody is signed in', async () => {
    jar.values = { tl_customer: TOKEN };
    const { getUser } = setup(() =>
      json({ error: { code: 'INTERNAL_ERROR', message: 'boom', request_id: 'req_2' } }, 500),
    );
    await expect(getUser()).rejects.toThrow(/500/);
  });
});
