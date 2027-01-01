import type { z } from 'zod';
import { AppException } from '../errors/app.exception.js';

// Cursor pagination hands the client an opaque string that says where the next page starts, instead
// of a page number, so rows added or removed while someone pages through a list never shift it.
// The string is base64url JSON. It is not secret and not signed: the server treats it as untrusted
// input, and `decodeCursor` checks its shape.

export const encodeCursor = (position: unknown): string => Buffer.from(JSON.stringify(position)).toString('base64url');

// Returns the position, or answers 400 when the string is not a cursor this endpoint could have issued.
export function decodeCursor<S extends z.ZodType>(raw: string, shape: S): z.infer<S> {
  try {
    const parsed = shape.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (parsed.success) return parsed.data;
  } catch {
    // Not JSON: falls through to the same answer as a wrong shape.
  }
  throw new AppException('VALIDATION_FAILED', 'Request validation failed', {
    errors: [{ field: 'cursor', message: 'The cursor is not valid' }],
  });
}
