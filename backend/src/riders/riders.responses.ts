import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import type { OfferJson } from '../dispatch/offers.service.js';
import { pointSchema } from '../orders/orders.responses.js';

// Response schemas for the OpenAPI document; the checks at the bottom keep them identical to
// what the code returns.

export const offerSchema = z
  .object({
    offer_id: z.uuid(),
    order_id: z.uuid(),
    expires_at: z.iso.datetime(),
    seconds_left: z.number().describe('By the database clock when the list was read, one decimal'),
    pickup: pointSchema,
    dropoff: pointSchema,
    total: z.number().describe('Order total in rupees'),
  })
  .meta({ id: 'Offer' });

export const offerListSchema = z.object({ offers: z.array(offerSchema) }).meta({ id: 'OfferList' });

assertSameShape<Equal<z.infer<typeof offerSchema>, OfferJson>>();
