import { describe, expect, it } from 'vitest';
import {
  clientIp,
  isCrossSiteWrite,
  newRequestId,
  readBody,
  readCookie,
  requestIdFrom,
} from './http';

describe('readCookie', () => {
  it('finds a cookie among others', () => {
    expect(readCookie('a=1; tl_customer=abc.def.ghi; b=2', 'tl_customer')).toBe('abc.def.ghi');
  });

  it('does not match a cookie whose name only ends or starts the same', () => {
    expect(readCookie('xtl_customer=1; tl_customer2=2', 'tl_customer')).toBeUndefined();
  });

  it('takes the first when a name is repeated', () => {
    expect(readCookie('tl_customer=first; tl_customer=second', 'tl_customer')).toBe('first');
  });

  it('decodes a quoted or percent-encoded value and survives a broken one', () => {
    expect(readCookie('c="a b"', 'c')).toBe('a b');
    expect(readCookie('c=a%20b', 'c')).toBe('a b');
    expect(readCookie('c=%E0%A4%A', 'c')).toBeUndefined();
  });

  it('gives nothing for no header or an empty one', () => {
    expect(readCookie(null, 'c')).toBeUndefined();
    expect(readCookie('', 'c')).toBeUndefined();
    expect(readCookie('novalue', 'novalue')).toBeUndefined();
  });
});

describe('clientIp', () => {
  const headers = (value: string) => new Headers({ 'x-forwarded-for': value });

  it('is null unless the header is trusted, whatever it says', () => {
    expect(clientIp(headers('203.0.113.9'), false)).toBeNull();
  });

  it('takes the first address when it is trusted', () => {
    expect(clientIp(headers('203.0.113.9'), true)).toBe('203.0.113.9');
    expect(clientIp(headers('203.0.113.9, 10.0.0.1, 10.0.0.2'), true)).toBe('203.0.113.9');
    expect(clientIp(headers('2001:db8::1'), true)).toBe('2001:db8::1');
  });

  it('ignores a value that is not an address (the backend would ignore it too)', () => {
    for (const value of [
      '',
      'unknown',
      'evil.example.com',
      '999.1.1.1',
      '1.2.3.4:80',
      '<script>',
    ]) {
      expect(clientIp(headers(value), true), value).toBeNull();
    }
    expect(clientIp(new Headers(), true)).toBeNull();
  });
});

describe('isCrossSiteWrite', () => {
  const request = (method: string, site?: string) =>
    new Request('http://app.test/x', {
      method,
      ...(site ? { headers: { 'sec-fetch-site': site } } : {}),
    });

  it('blocks a write from another site or another origin of the same site', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(isCrossSiteWrite(request(method, 'cross-site')), method).toBe(true);
      expect(isCrossSiteWrite(request(method, 'same-site')), method).toBe(true);
    }
  });

  it('lets through a write from this app, and one that is not from a browser', () => {
    expect(isCrossSiteWrite(request('POST', 'same-origin'))).toBe(false);
    expect(isCrossSiteWrite(request('POST', 'none'))).toBe(false);
    expect(isCrossSiteWrite(request('POST'))).toBe(false);
  });

  it('never blocks a read', () => {
    expect(isCrossSiteWrite(request('GET', 'cross-site'))).toBe(false);
    expect(isCrossSiteWrite(request('HEAD', 'same-site'))).toBe(false);
  });
});

describe('request ids', () => {
  it('makes ids in the backend’s style', () => {
    expect(newRequestId()).toMatch(/^req_[0-9a-f]{16}$/);
    expect(newRequestId()).not.toBe(newRequestId());
  });

  it('keeps a sane id from the caller and replaces anything else', () => {
    expect(requestIdFrom(new Headers({ 'x-request-id': 'req_abc-123.x' }))).toBe('req_abc-123.x');
    for (const bad of ['has space', 'a'.repeat(129), 'line\nbreak', '<x>']) {
      const given = new Headers();
      try {
        given.set('x-request-id', bad);
      } catch {
        continue; // the platform refused the value already
      }
      expect(requestIdFrom(given)).toMatch(/^req_[0-9a-f]{16}$/);
    }
    expect(requestIdFrom(new Headers())).toMatch(/^req_/);
  });
});

describe('readBody', () => {
  const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
    new Request('http://app.test/x', { method: 'POST', body, headers });

  it('reads a body that fits', async () => {
    const body = await readBody(post('hello'), 10);
    expect(body).not.toBe('too-large');
    expect(new TextDecoder().decode(body as Uint8Array)).toBe('hello');
  });

  it('gives an empty body for no body', async () => {
    expect(await readBody(new Request('http://app.test/x'), 10)).toEqual(new Uint8Array());
  });

  it('refuses a body above the limit, by its declared length and by what actually arrives', async () => {
    expect(await readBody(post('x', { 'content-length': '999' }), 10)).toBe('too-large');
    expect(await readBody(post('x'.repeat(11)), 10)).toBe('too-large');
    expect(await readBody(post('x'.repeat(10)), 10)).not.toBe('too-large');
  });

  it('counts a streamed body with no declared length', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 5; i++) controller.enqueue(new Uint8Array(4));
        controller.close();
      },
    });
    const request = new Request('http://app.test/x', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(await readBody(request, 19)).toBe('too-large');
  });
});
