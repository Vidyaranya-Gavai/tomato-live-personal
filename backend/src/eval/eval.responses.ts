import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import type { ActorsResult } from './eval.service.js';

// Response schema for the OpenAPI document; the check at the bottom keeps it identical to what
// the code returns.

const actor = { id: z.uuid(), token: z.string().describe('Bearer token for this actor') };

export const actorsResultSchema = z
  .object({
    riders: z.array(z.object({ ...actor, capacity: z.number().int() })),
    restaurants: z.array(z.object(actor).describe('`id` is the restaurant; the token belongs to its owner')),
    customers: z.array(z.object(actor)),
  })
  .meta({ id: 'ActorsResult' });

assertSameShape<Equal<z.infer<typeof actorsResultSchema>, ActorsResult>>();
