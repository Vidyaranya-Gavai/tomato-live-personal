import { afterEach, describe, expect, it, vi } from 'vitest';
import { newIdempotencyKey } from './idempotency';

// The backend's rule for the header (src/common/idempotency): 1 to 255 printable ASCII characters,
// no spaces.
const BACKEND_KEY_PATTERN = /^[\x21-\x7E]{1,255}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('newIdempotencyKey', () => {
  it('makes a UUID the backend accepts', () => {
    const key = newIdempotencyKey();
    expect(key).toMatch(UUID_V4);
    expect(key).toMatch(BACKEND_KEY_PATTERN);
  });

  it('never repeats', () => {
    const keys = new Set(Array.from({ length: 1000 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(1000);
  });

  it('builds a version 4 UUID from getRandomValues where randomUUID is missing (plain http)', () => {
    const getRandomValues = vi.fn(<T extends ArrayBufferView>(array: T): T => {
      new Uint8Array(array.buffer).fill(0xff); // the worst case for the version and variant bits
      return array;
    });
    vi.stubGlobal('crypto', { getRandomValues });
    const key = newIdempotencyKey();
    expect(getRandomValues).toHaveBeenCalledOnce();
    expect(key).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(key).toMatch(UUID_V4);
  });

  it('makes valid, distinct keys through the fallback too', () => {
    // the real random source, with randomUUID taken away
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    const keys = new Set(Array.from({ length: 500 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(500);
    for (const key of keys) {
      expect(key).toMatch(UUID_V4);
      expect(key).toMatch(BACKEND_KEY_PATTERN);
    }
  });

  it('throws rather than make a guessable key when there is no secure random source', () => {
    vi.stubGlobal('crypto', undefined);
    expect(() => newIdempotencyKey()).toThrow(/secure random/);
    vi.stubGlobal('crypto', {});
    expect(() => newIdempotencyKey()).toThrow(/secure random/);
  });
});
