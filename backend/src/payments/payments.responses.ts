import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import type { WebhookResult } from './payments.service.js';

// Response schema for the OpenAPI document; the check at the bottom keeps it identical to what
// the code returns.

export const webhookResultSchema = z
  .object({
    status: z.enum(['processed', 'ignored', 'duplicate']),
    reason: z
      .enum(['ALREADY_PAID', 'ORDER_NOT_FOUND', 'AMOUNT_MISMATCH', 'UNSUPPORTED_EVENT_TYPE'])
      .optional()
      .describe('Why an event was ignored'),
  })
  .meta({ id: 'WebhookResult' });

assertSameShape<Equal<z.infer<typeof webhookResultSchema>, WebhookResult>>();
