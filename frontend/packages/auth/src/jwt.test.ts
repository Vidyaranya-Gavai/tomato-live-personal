import { describe, expect, it } from 'vitest';
import { isRole } from './apps';
import { readToken } from './jwt';
import { makeToken, USER } from './test-helpers';

const NOW = 1_800_000_000;

describe('readToken', () => {
  it('reads the claims of a token that has not expired', () => {
    const reading = readToken(makeToken({ role: 'RIDER', exp: NOW + 60 }), NOW);
    expect(reading).toEqual({
      state: 'valid',
      claims: { sub: USER.id, role: 'RIDER', exp: NOW + 60 },
    });
  });

  it('says expired, with the claims, once the time has come (not a second later)', () => {
    expect(readToken(makeToken({ exp: NOW + 1 }), NOW).state).toBe('valid');
    expect(readToken(makeToken({ exp: NOW }), NOW).state).toBe('expired');
    expect(readToken(makeToken({ exp: NOW - 5000 }), NOW)).toMatchObject({
      state: 'expired',
      claims: { role: 'CUSTOMER' },
    });
  });

  it('says missing for no token at all', () => {
    for (const value of [undefined, null, '']) expect(readToken(value, NOW).state).toBe('missing');
  });

  it.each([
    ['one segment', 'abc'],
    ['two segments', 'abc.def'],
    ['four segments', 'a.b.c.d'],
    ['an empty segment', 'a..c'],
    ['characters that are not base64url', 'a.b+/=.c'],
    ['a payload that is not base64', 'a.!!!!.c'],
    ['a payload that is not JSON', `a.${Buffer.from('not json').toString('base64url')}.c`],
    ['a payload that is a list', `a.${Buffer.from('[1]').toString('base64url')}.c`],
    ['a payload that is null', `a.${Buffer.from('null').toString('base64url')}.c`],
  ])('says invalid for %s', (_label, token) => {
    expect(readToken(token, NOW).state).toBe('invalid');
  });

  it.each([
    ['no sub', { sub: '' }],
    ['a numeric sub', { sub: 7 }],
    ['an unknown role', { role: 'SUPERUSER' }],
    ['a role of the wrong case', { role: 'customer' }],
    ['no exp', { exp: undefined }],
    ['a string exp', { exp: '99999999999' }],
    ['a non-finite exp', { exp: null }],
  ])('says invalid for a token with %s', (_label, override) => {
    const base = { sub: USER.id, role: 'CUSTOMER', exp: NOW + 60 };
    const payload = Buffer.from(JSON.stringify({ ...base, ...override })).toString('base64url');
    expect(readToken(`a.${payload}.c`, NOW).state).toBe('invalid');
  });

  it('decodes a payload with non-ASCII text and base64url padding cases', () => {
    for (const sub of ['a', 'ab', 'abc', 'abcd', 'नमस्ते', '😀-user']) {
      expect(readToken(makeToken({ sub, exp: NOW + 9 }), NOW)).toMatchObject({
        state: 'valid',
        claims: { sub },
      });
    }
  });

  it('does not care about the signature: it is a reader, not a check', () => {
    const [header, payload] = makeToken({ exp: NOW + 60 }).split('.');
    expect(readToken(`${header}.${payload}.forged`, NOW).state).toBe('valid');
  });
});

describe('isRole', () => {
  it('accepts exactly the four roles', () => {
    for (const role of ['CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN'])
      expect(isRole(role)).toBe(true);
    for (const value of ['', 'admin', 'toString', '__proto__', 'constructor', 1, null, undefined]) {
      expect(isRole(value)).toBe(false);
    }
  });
});
