import { BFF_SECRET_HEADER, CLIENT_IP_HEADER, callerIp } from './client-ip.js';

const SECRET = 's3cret-'.repeat(6); // 42 characters
const PROXY = '76.76.21.21';

const request = (headers: Record<string, string | string[] | undefined> = {}, ip: string | undefined = PROXY) => ({ ip, headers });
// `secret` is sent as given; null leaves the header out (undefined would fall to the default).
const viaProxy = (clientIp: string | string[] | undefined, secret: string | string[] | null = SECRET) =>
  request({ [BFF_SECRET_HEADER]: secret ?? undefined, [CLIENT_IP_HEADER]: clientIp });

describe('callerIp', () => {
  describe('with no secret configured', () => {
    it('is the address the connection came from, whatever the headers say', () => {
      expect(callerIp(request(), undefined)).toBe(PROXY);
      expect(callerIp(viaProxy('203.0.113.7'), undefined)).toBe(PROXY);
      expect(callerIp(viaProxy('203.0.113.7', ''), undefined)).toBe(PROXY);
    });
  });

  describe('with a secret configured', () => {
    it('uses X-Client-IP when X-BFF-Secret is the secret', () => {
      expect(callerIp(viaProxy('203.0.113.7'), SECRET)).toBe('203.0.113.7');
    });

    it('takes an IPv6 address, and ignores spaces around it', () => {
      expect(callerIp(viaProxy('2001:db8::1'), SECRET)).toBe('2001:db8::1');
      expect(callerIp(viaProxy('  203.0.113.7 '), SECRET)).toBe('203.0.113.7');
    });

    it('is the connection address for an ordinary request with neither header', () => {
      expect(callerIp(request(), SECRET)).toBe(PROXY);
    });

    // The whole point: a caller who does not know the secret must not be able to choose their address.
    it.each([
      ['no secret header', null],
      ['an empty one', ''],
      ['a wrong one', 'not-the-secret'],
      ['the secret with something added', `${SECRET}x`],
      ['the secret cut short', SECRET.slice(0, -1)],
      ['the secret in another case', SECRET.toUpperCase()],
      ['the secret twice (a repeated header)', [SECRET, SECRET]],
    ])('ignores X-Client-IP when the request has %s', (_name, secret) => {
      expect(callerIp(viaProxy('203.0.113.7', secret), SECRET)).toBe(PROXY);
    });

    it('does not fail on a secret of a different length', () => {
      expect(() => callerIp(viaProxy('203.0.113.7', 'a'), SECRET)).not.toThrow();
      expect(() => callerIp(viaProxy('203.0.113.7', 'a'.repeat(5000)), SECRET)).not.toThrow();
    });

    it('is the connection address when the proxy proves itself but names nobody', () => {
      expect(callerIp(viaProxy(undefined), SECRET)).toBe(PROXY);
      expect(callerIp(viaProxy(''), SECRET)).toBe(PROXY);
    });

    // A proxy that sends rubbish ends up sharing its own bucket (stricter), never getting a free one.
    it.each(['not-an-ip', '999.1.1.1', '203.0.113.7:8080', '203.0.113.7, 198.51.100.2', '203.0.113', '<script>', '0x7f.1', ['203.0.113.7', '198.51.100.2']])(
      'falls back to the connection address for the claimed address %j',
      (claimed) => {
        expect(callerIp(viaProxy(claimed), SECRET)).toBe(PROXY);
      },
    );
  });
});
