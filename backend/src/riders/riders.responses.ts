import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import type { OfferJson } from '../dispatch/offers.service.js';
import { RiderStatus } from '../generated/prisma/enums.js';
import { pointSchema } from '../orders/orders.responses.js';
import type { RiderStateJson } from './rider-state.js';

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

export const riderStateShape = {
  status: z.enum(RiderStatus).describe('The database copy of presence, which dispatch checks: ONLINE while pinging'),
  capacity: z.number().int().describe('Orders the rider can carry at once'),
  active_load: z.number().int().describe('Orders accepted and not yet delivered'),
  reserved: z.number().int().describe('Slots held by offers still waiting for an answer'),
  last_location: z
    .object({
      lat: z.number(),
      lng: z.number(),
      heading: z.number().nullable().describe('Degrees, when the last ping sent it'),
      speed: z.number().nullable().describe('Metres per second, when the last ping sent it'),
      accuracy: z.number().nullable().describe('Metres, when the last ping sent it'),
    })
    .nullable()
    .describe('The last accepted ping, however old; null when none is stored'),
  last_seen_at: z.iso.datetime().nullable().describe('When the server received that ping'),
};

export const riderStateSchema = z.object(riderStateShape).meta({ id: 'RiderState' });

assertSameShape<Equal<z.infer<typeof riderStateSchema>, RiderStateJson>>();
