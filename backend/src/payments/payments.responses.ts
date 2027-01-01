import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import { PaymentStatus } from '../generated/prisma/enums.js';
import type { MockCheckoutResult } from './mock-checkout.service.js';
import type { WebhookResult } from './payments.service.js';

// Response schema for the OpenAPI document; the check at the bottom keeps it identical to what
// the code returns.

// Why an event was ignored.
const webhookReason = z.enum(['ALREADY_PAID', 'ORDER_NOT_FOUND', 'AMOUNT_MISMATCH', 'UNSUPPORTED_EVENT_TYPE']);

export const webhookResultSchema = z
  .object({
    status: z.enum(['processed', 'ignored', 'duplicate']),
    reason: webhookReason.optional().describe('Why an event was ignored'),
  })
  .meta({ id: 'WebhookResult' });

assertSameShape<Equal<z.infer<typeof webhookResultSchema>, WebhookResult>>();

export const mockCheckoutResultSchema = z
  .object({
    result: z.enum(['processed', 'ignored', 'duplicate']),
    reason: webhookReason.optional().describe('Why the payment was ignored'),
    payment_status: z.enum(PaymentStatus).describe('The order\'s payment status after this call'),
  })
  .meta({ id: 'MockCheckoutResult' });

assertSameShape<Equal<z.infer<typeof mockCheckoutResultSchema>, MockCheckoutResult>>();
