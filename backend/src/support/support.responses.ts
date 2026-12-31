import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import { OrderStatus, PaymentStatus } from '../generated/prisma/enums.js';
import { DELAY_REASONS, type Stage } from './delay-classifier.js';
import type { DelayReport, SupportAnswer } from './support.service.js';

// Response schemas for the OpenAPI document; the checks at the bottom keep them identical to
// what the code returns.

const delayReasonSchema = z.enum(DELAY_REASONS).meta({ id: 'DelayReason' });

const STAGES = ['payment', 'restaurant_accept', 'kitchen', 'dispatch', 'pickup', 'transit'] as const;
const stageSchema = z.enum(STAGES).meta({ id: 'DelayStage' });

export const supportAnswerSchema = z
  .object({
    answer: z.string().describe('The only text a model may have written; every other field is copied from the database'),
    order_id: z.uuid().nullable(),
    status: z.enum(OrderStatus).nullable(),
    payment_status: z.enum(PaymentStatus).nullable(),
    eta_seconds: z.number().int().nullable(),
    delay: z
      .object({ reason: delayReasonSchema, is_delayed: z.boolean(), evidence: z.array(z.string()) })
      .nullable(),
    tools_used: z.array(z.string()),
    source: z.enum(['llm', 'fallback']),
    fallback_reason: z.string().optional().describe('Why the template answered instead of the model'),
  })
  .meta({ id: 'SupportAnswer' });

export const delayReportSchema = z
  .object({
    generated_at: z.iso.datetime(),
    counts: z.record(delayReasonSchema, z.number().int()),
    orders: z.array(
      z.object({
        order_id: z.uuid(),
        status: z.enum(OrderStatus),
        restaurant: z.string(),
        reason: delayReasonSchema,
        is_delayed: z.boolean(),
        stage: stageSchema.nullable(),
        overrun_seconds: z.number().int(),
        evidence: z.array(z.string()),
        eta_seconds: z.number().int().nullable(),
        age_seconds: z.number().int(),
      }),
    ),
  })
  .meta({ id: 'DelayReport' });

assertSameShape<Equal<(typeof STAGES)[number], Stage>>();
assertSameShape<Equal<z.infer<typeof supportAnswerSchema>, SupportAnswer>>();
assertSameShape<Equal<z.infer<typeof delayReportSchema>, DelayReport>>();
