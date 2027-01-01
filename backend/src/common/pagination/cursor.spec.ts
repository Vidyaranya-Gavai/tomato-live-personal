import { z } from 'zod';
import { AppException } from '../errors/app.exception.js';
import { decodeCursor, encodeCursor } from './cursor.js';

const shape = z.object({ k: z.number(), id: z.uuid() });
const position = { k: 1234.5678901234, id: '3f0f4b56-1d4c-4c7e-9d62-0c1f7b1d2a11' };

describe('cursor', () => {
  it('round-trips a position exactly, floats included', () => {
    expect(decodeCursor(encodeCursor(position), shape)).toEqual(position);
  });

  it('is URL-safe', () => {
    expect(encodeCursor({ k: 'a/b+c?d', id: 'x'.repeat(40) })).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ['not base64 or JSON', '%%%not-a-cursor%%%'],
    ['JSON of the wrong shape', encodeCursor({ k: 'text', id: 'nope' })],
    ['JSON that is not an object', encodeCursor('hello')],
    ['empty', ''],
  ])('refuses %s with a 400 naming the cursor', (_name, raw) => {
    try {
      decodeCursor(raw, shape);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify((error as AppException).details)).toContain('cursor');
    }
  });
});
