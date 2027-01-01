import { describe, expect, it } from 'vitest';
import { readServerEnv } from './env';

const OK = { BACKEND_URL: 'http://127.0.0.1:3000' };
const read = (env: Record<string, string | undefined>) => readServerEnv(env as NodeJS.ProcessEnv);

describe('readServerEnv', () => {
  it('reads the backend address and applies the defaults', () => {
    expect(read(OK)).toEqual({
      backendUrl: 'http://127.0.0.1:3000',
      sharedSecret: undefined,
      secureCookie: false,
      trustForwardedFor: false,
    });
  });

  it('accepts a trailing slash and normalises it away', () => {
    expect(read({ BACKEND_URL: 'https://api.example.com/' }).backendUrl).toBe(
      'https://api.example.com',
    );
    expect(read({ BACKEND_URL: ' http://localhost:3000 ' }).backendUrl).toBe(
      'http://localhost:3000',
    );
  });

  it('refuses a missing address and tells the reader where to set it', () => {
    expect(() => read({})).toThrow(/BACKEND_URL is not set.*\.env\.local/);
    expect(() => read({ BACKEND_URL: '  ' })).toThrow(/not set/);
  });

  it.each([
    ['not a URL', 'backend'],
    ['another scheme', 'ftp://host'],
  ])('refuses an address that is %s', (_label, value) => {
    expect(() => read({ BACKEND_URL: value })).toThrow(/BACKEND_URL/);
  });

  it('refuses an address with a path, and says what to use instead', () => {
    expect(() => read({ BACKEND_URL: 'http://host:3000/api' })).toThrow(/Use http:\/\/host:3000/);
    expect(() => read({ BACKEND_URL: 'http://host:3000/?x=1' })).toThrow(/no path/);
  });

  it('checks the shared secret is long enough, as the backend does', () => {
    expect(() => read({ ...OK, BFF_SHARED_SECRET: 'short' })).toThrow(/at least 32/);
    expect(read({ ...OK, BFF_SHARED_SECRET: 'x'.repeat(32) }).sharedSecret).toBe('x'.repeat(32));
    expect(read({ ...OK, BFF_SHARED_SECRET: '' }).sharedSecret).toBeUndefined();
  });

  it('marks the cookie Secure in production unless told otherwise', () => {
    expect(read({ ...OK, NODE_ENV: 'production' }).secureCookie).toBe(true);
    expect(read({ ...OK, NODE_ENV: 'development' }).secureCookie).toBe(false);
    expect(
      read({ ...OK, NODE_ENV: 'production', SESSION_COOKIE_SECURE: 'false' }).secureCookie,
    ).toBe(false);
    expect(
      read({ ...OK, NODE_ENV: 'development', SESSION_COOKIE_SECURE: 'true' }).secureCookie,
    ).toBe(true);
  });

  it('trusts X-Forwarded-For only when told to, or on Vercel', () => {
    expect(read(OK).trustForwardedFor).toBe(false);
    expect(read({ ...OK, TRUST_FORWARDED_FOR: 'true' }).trustForwardedFor).toBe(true);
    expect(read({ ...OK, TRUST_FORWARDED_FOR: 'yes' }).trustForwardedFor).toBe(false);
    expect(read({ ...OK, VERCEL: '1' }).trustForwardedFor).toBe(true);
  });
});
