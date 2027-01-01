import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { APPS } from './apps';
import { createRouteGuard, matchesPath, safeRedirectPath } from './guard';
import { makeToken, setCookie } from './test-helpers';

const NOW = Math.floor(Date.now() / 1000);
const guard = createRouteGuard(APPS.customer, { public: ['/', '/restaurants/*'] });

function request(path: string, cookie?: string) {
  return new NextRequest(`http://app.test${path}`, cookie ? { headers: { cookie } } : {});
}
const customer = (token: string) => `tl_customer=${token}`;

function isRedirect(response: Response, to: string) {
  expect(response.status).toBe(307);
  const location = new URL(response.headers.get('location') ?? '');
  expect(location.host).toBe('app.test');
  expect(location.pathname + location.search).toBe(to);
}
function passes(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-next')).toBe('1');
}

describe('with no session', () => {
  it('sends a page that needs one to the sign-in page, remembering where it was going', () => {
    isRedirect(guard(request('/orders?tab=past')), '/sign-in?next=%2Forders%3Ftab%3Dpast');
    isRedirect(guard(request('/account')), '/sign-in?next=%2Faccount');
  });

  it('lets the open pages through: the ones listed, and the sign-in and sign-up pages', () => {
    for (const path of [
      '/',
      '/restaurants',
      '/restaurants/abc',
      '/restaurants/abc/menu',
      '/sign-in',
      '/sign-up',
    ]) {
      passes(guard(request(path)));
    }
  });

  it('does not treat a longer name as an open page', () => {
    isRedirect(guard(request('/restaurants-admin')), '/sign-in?next=%2Frestaurants-admin');
    isRedirect(guard(request('/sign-in-help')), '/sign-in?next=%2Fsign-in-help');
  });

  it('sends the wrong-account page to sign-in too: it needs a session', () => {
    isRedirect(guard(request('/wrong-account')), '/sign-in?next=%2Fwrong-account');
  });

  it('sets no cookie when there was none to remove', () => {
    expect(setCookie(guard(request('/orders')))).toBe('');
    expect(setCookie(guard(request('/')))).toBe('');
  });

  it('ignores the session cookie of another app', () => {
    const other = `tl_rider=${makeToken({ role: 'RIDER' })}; tl_admin=${makeToken({ role: 'ADMIN' })}`;
    isRedirect(guard(request('/orders', other)), '/sign-in?next=%2Forders');
  });
});

describe('with an expired or unreadable session', () => {
  const expired = makeToken({ exp: NOW - 10 });

  it.each([
    ['expired', expired],
    ['garbage', 'not-a-token'],
    ['a token with an unknown role', makeToken({ role: 'SUPERUSER' })],
  ])('treats %s as no session and removes the cookie', (_label, token) => {
    const response = guard(request('/orders', customer(token)));
    isRedirect(response, '/sign-in?next=%2Forders');
    expect(setCookie(response)).toMatch(/^tl_customer=;/);
    expect(setCookie(response)).toContain('Max-Age=0');
  });

  it('still shows an open page, and removes the cookie there too', () => {
    const response = guard(request('/', customer(expired)));
    passes(response);
    expect(setCookie(response)).toMatch(/^tl_customer=;/);
  });
});

describe('with a session of this app’s role', () => {
  const token = makeToken({ role: 'CUSTOMER', exp: NOW + 600 });

  it('lets every page through', () => {
    for (const path of ['/', '/orders', '/orders/abc', '/restaurants/abc']) {
      passes(guard(request(path, customer(token))));
    }
  });

  it('sends the sign-in, sign-up and wrong-account pages home', () => {
    for (const path of ['/sign-in', '/sign-up', '/wrong-account']) {
      isRedirect(guard(request(path, customer(token))), '/');
    }
  });

  it('does not touch the cookie', () => {
    expect(setCookie(guard(request('/orders', customer(token))))).toBe('');
  });
});

describe('with a session for another role', () => {
  const rider = makeToken({ role: 'RIDER', exp: NOW + 600 });

  it('sends a page that needs a session to the wrong-account page', () => {
    isRedirect(guard(request('/orders', customer(rider))), '/wrong-account');
    isRedirect(guard(request('/account', customer(rider))), '/wrong-account');
  });

  it('shows the wrong-account page itself, the open pages, and the sign-in page (to switch account)', () => {
    for (const path of ['/wrong-account', '/', '/restaurants/abc', '/sign-in', '/sign-up']) {
      passes(guard(request(path, customer(rider))));
    }
  });

  it('does not remove the cookie: signing out does that, on purpose', () => {
    expect(setCookie(guard(request('/orders', customer(rider))))).toBe('');
  });

  it.each([
    ['restaurant', 'RESTAURANT'],
    ['rider', 'RIDER'],
    ['admin', 'ADMIN'],
  ] as const)('lets only a %s session into the %s app', (app, role) => {
    const appGuard = createRouteGuard(APPS[app]);
    const cookie = (r: string) => `tl_${app}=${makeToken({ role: r, exp: NOW + 600 })}`;
    passes(appGuard(request('/dashboard', cookie(role))));
    isRedirect(appGuard(request('/dashboard', cookie('CUSTOMER'))), '/wrong-account');
  });
});

describe('options', () => {
  it('uses other page names when asked', () => {
    const custom = createRouteGuard(APPS.rider, {
      signInPath: '/login',
      signUpPath: '/join',
      wrongAccountPath: '/nope',
      homePath: '/jobs',
    });
    isRedirect(custom(request('/deliveries')), '/login?next=%2Fdeliveries');
    passes(custom(request('/login')));
    passes(custom(request('/join')));
    const cookie = `tl_rider=${makeToken({ role: 'RIDER', exp: NOW + 600 })}`;
    isRedirect(custom(request('/login', cookie)), '/jobs');
    const wrong = `tl_rider=${makeToken({ role: 'CUSTOMER', exp: NOW + 600 })}`;
    isRedirect(custom(request('/deliveries', wrong)), '/nope');
  });

  it('protects every page except the sign-in ones when nothing is listed as open', () => {
    const closed = createRouteGuard(APPS.admin);
    isRedirect(closed(request('/')), '/sign-in?next=%2F');
    passes(closed(request('/sign-in')));
  });

  it('keeps a sign-up page open in the apps that have one, and not in the admin app', () => {
    passes(createRouteGuard(APPS.rider)(request('/sign-up')));
    isRedirect(createRouteGuard(APPS.admin)(request('/sign-up')), '/sign-in?next=%2Fsign-up');
  });
});

describe('matchesPath', () => {
  it.each([
    ['/', '/', true],
    ['/orders', '/orders', true],
    ['/orders/', '/orders', true],
    ['/orders/abc', '/orders', false],
    ['/orders', '/orders/*', true],
    ['/orders/abc/def', '/orders/*', true],
    ['/orders-old', '/orders/*', false],
    ['/xorders', '/orders/*', false],
    ['/anything', '/*', true],
    ['/', '/*', true],
  ])('%s against %s is %s', (path, pattern, expected) => {
    expect(matchesPath(path, pattern)).toBe(expected);
  });
});

describe('safeRedirectPath', () => {
  it('keeps a path on this site', () => {
    expect(safeRedirectPath('/orders/abc?tab=1#x')).toBe('/orders/abc?tab=1#x');
    expect(safeRedirectPath('/')).toBe('/');
  });

  it.each([
    ['a full URL', 'https://evil.example/'],
    ['a protocol-relative URL', '//evil.example/x'],
    ['a backslash trick', '/\\evil.example'],
    ['a relative path', 'orders'],
    ['a javascript URL', 'javascript:alert(1)'],
    ['a newline', '/ok\r\nSet-Cookie: x=1'],
    ['nothing', ''],
    ['null', null],
    ['undefined', undefined],
  ])('falls back for %s', (_label, value) => {
    expect(safeRedirectPath(value)).toBe('/');
    expect(safeRedirectPath(value, '/home')).toBe('/home');
  });
});
