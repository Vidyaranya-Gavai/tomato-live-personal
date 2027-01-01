import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { errorFixture as fixture, errorFixtures as fixtures } from './__fixtures__';
import {
  ApiError,
  ERROR_CODES,
  errorMessage,
  isApiError,
  isErrorCode,
  parseApiError,
  type ClientErrorCode,
} from './errors';

// The fixtures are real error responses captured from the running backend.
describe('parseApiError with real backend responses', () => {
  it.each(fixtures.map((f) => [f.name, f] as const))('%s', (_name, f) => {
    const error = parseApiError(f.status, f.body, new Headers(f.headers));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe(f.body.error.code);
    expect(error.message).toBe(f.body.error.message);
    expect(error.status).toBe(f.status);
    expect(error.request_id).toBe(f.body.error.request_id);
    expect(error.request_id).toBe(f.headers['x-request-id']); // the header and the body agree
  });

  it('reads the field errors of a validation failure', () => {
    const f = fixture('validation');
    const error = parseApiError(f.status, f.body, new Headers(f.headers));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.fieldErrors).toEqual([
      {
        field: 'role',
        message: "Invalid discriminator value. Expected 'CUSTOMER' | 'RIDER' | 'RESTAURANT'",
      },
    ]);
    expect(error.details).not.toBeNull();
  });

  it('has no details and no field errors when the backend sent none', () => {
    const f = fixture('invalid-credentials');
    const error = parseApiError(f.status, f.body, new Headers(f.headers));
    expect(error.details).toBeNull();
    expect(error.fieldErrors).toEqual([]);
    expect(error.retryAfterSeconds).toBeNull();
  });

  it('reads how long to wait from a rate-limit response', () => {
    const f = fixture('rate-limited');
    const error = parseApiError(f.status, f.body, new Headers(f.headers));
    expect(error.code).toBe('RATE_LIMITED');
    expect(error.retryAfterSeconds).toBe(60);
    expect(error.userMessage).toBe('Too many requests. Try again in 60 seconds.');
    expect(error.details).toMatchObject({ retry_after_seconds: 60, limit: 10, window_seconds: 60 });
  });

  it('falls back to the Retry-After header when the body has no number', () => {
    const f = fixture('rate-limited');
    const body = { error: { ...f.body.error, details: undefined } };
    const error = parseApiError(429, body, new Headers({ 'retry-after': '7' }));
    expect(error.retryAfterSeconds).toBe(7);
  });

  it('says "1 second", not "1 seconds"', () => {
    const error = new ApiError({
      code: 'RATE_LIMITED',
      message: 'x',
      status: 429,
      retryAfterSeconds: 1,
    });
    expect(error.userMessage).toBe('Too many requests. Try again in 1 second.');
  });

  it('uses the generic sentence for a 429 that does not say how long', () => {
    const error = parseApiError(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } });
    expect(error.userMessage).toBe(errorMessage('RATE_LIMITED'));
  });
});

describe('parseApiError with bodies the backend did not write', () => {
  it('maps a proxy error page to a code by its status and keeps the request id header', () => {
    const html = '<html><body><h1>502 Bad Gateway</h1></body></html>';
    const error = parseApiError(502, html, new Headers({ 'x-request-id': 'req_abc' }));
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.message).toBe('HTTP 502');
    expect(error.request_id).toBe('req_abc');
    expect(error.details).toBeNull();
  });

  it.each([
    [400, 'BAD_REQUEST'],
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [429, 'RATE_LIMITED'],
    [500, 'INTERNAL_ERROR'],
    [502, 'INTERNAL_ERROR'],
    [503, 'SERVICE_UNAVAILABLE'],
    [504, 'INTERNAL_ERROR'],
    [418, 'UNKNOWN_ERROR'],
    [422, 'UNKNOWN_ERROR'],
  ] as const)('status %i without a usable body is %s', (status, code) => {
    expect(parseApiError(status, undefined).code).toBe(code);
    expect(parseApiError(status, '').code).toBe(code);
  });

  it.each([
    ['null', null],
    ['an array', [{ error: { code: 'FORBIDDEN' } }]],
    ['a string error', { error: 'nope' }],
    ['a numeric code', { error: { code: 42, message: 'x' } }],
    ['no code', { error: { message: 'x' } }],
    ['details that is not an object', { error: { code: 'NOT_FOUND', details: 'x' } }],
  ])('does not break on %s', (_label, body) => {
    const error = parseApiError(404, body);
    expect(error).toBeInstanceOf(ApiError);
    expect(isErrorCode(error.code)).toBe(true);
    expect(error.details).toBeNull();
  });

  it('does not trust a code this build does not know: it uses the status instead', () => {
    const error = parseApiError(409, {
      error: { code: 'A_NEW_BACKEND_CODE', message: 'something new', request_id: 'req_1' },
    });
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe('something new');
    expect(error.request_id).toBe('req_1');
  });

  it('ignores field errors that are not { field, message } strings', () => {
    const error = parseApiError(400, {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'x',
        details: { errors: [{ field: 'a', message: 'ok' }, { field: 1 }, 'text', null] },
      },
    });
    expect(error.fieldErrors).toEqual([{ field: 'a', message: 'ok' }]);
  });

  it('ignores a Retry-After that is a date or negative', () => {
    const date = parseApiError(
      429,
      '',
      new Headers({ 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }),
    );
    const negative = parseApiError(429, '', new Headers({ 'retry-after': '-5' }));
    expect(date.retryAfterSeconds).toBeNull();
    expect(negative.retryAfterSeconds).toBeNull();
  });
});

describe('errorMessage', () => {
  // The backend documents the same list of codes on every error response. Read it from the generated
  // schema, so a regenerated schema with a new code fails here until a message is written for it.
  const schema = readFileSync(new URL('./schema.d.ts', import.meta.url), 'utf8');
  const lists = [...schema.matchAll(/^\s+code: ((?:"[A-Z_]+"(?: \| )?)+);\r?$/gm)].map((m) =>
    [...(m[1] ?? '').matchAll(/"([A-Z_]+)"/g)].map((c) => c[1]),
  );
  const backendCodes = [...new Set(lists.flat())];

  it('found the error code list in the generated schema', () => {
    expect(lists.length).toBeGreaterThan(20);
    expect(backendCodes.length).toBeGreaterThanOrEqual(24);
  });

  it('the schema lists the same codes on every error response', () => {
    const distinct = new Set(lists.map((list) => list.join('|')));
    expect(distinct.size).toBe(1);
  });

  it('has a message for every code the backend can send', () => {
    for (const code of backendCodes) {
      expect(isErrorCode(code), `no message for ${code}`).toBe(true);
      expect(errorMessage(code as string).length, `empty message for ${code}`).toBeGreaterThan(10);
    }
  });

  it('has a message for the codes made up on the client, and nothing else', () => {
    const clientCodes: ClientErrorCode[] = ['NETWORK_ERROR', 'UNKNOWN_ERROR'];
    expect([...ERROR_CODES].sort()).toEqual([...backendCodes, ...clientCodes].sort() as string[]);
  });

  it('gives a generic sentence for a code it does not know, never a property of Object', () => {
    const generic = errorMessage('UNKNOWN_ERROR');
    for (const code of [
      'SOMETHING_NEW',
      '',
      'toString',
      'constructor',
      '__proto__',
      'hasOwnProperty',
    ]) {
      expect(errorMessage(code), code).toBe(generic);
      expect(isErrorCode(code), code).toBe(false);
    }
  });

  it('never shows a person a code name or a status number', () => {
    for (const code of ERROR_CODES) {
      expect(errorMessage(code)).not.toMatch(/[A-Z]{3,}_[A-Z_]+|\b[1-5]\d\d\b/);
    }
  });
});

describe('isApiError', () => {
  it('recognises an ApiError, also one from another copy of the module', () => {
    const real = new ApiError({ code: 'NOT_FOUND', message: 'x', status: 404 });
    const fromElsewhere = Object.assign(new Error('x'), { name: 'ApiError' });
    expect(isApiError(real)).toBe(true);
    expect(isApiError(fromElsewhere)).toBe(true);
  });

  it('rejects everything else', () => {
    for (const value of [
      new Error('x'),
      new TypeError('x'),
      'ApiError',
      { name: 'ApiError' },
      null,
      undefined,
    ]) {
      expect(isApiError(value)).toBe(false);
    }
  });
});
