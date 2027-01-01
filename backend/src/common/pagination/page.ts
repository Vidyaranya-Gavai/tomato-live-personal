import { z } from 'zod';

// The two query parameters every paged list takes. Lists answer with `next_cursor`, which is passed
// back as `cursor` (see cursor.ts for what it holds).
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

export const limitParam = z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE);
export const cursorParam = z.string().min(1).max(500).optional().describe('`next_cursor` from the previous page');
