import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import { OrderStatus, PaymentStatus } from '../generated/prisma/enums.js';
import type { EtaPhase } from './eta.js';
import type { TrackingState } from './tracking.state.js';

// The messages on GET /api/orders/:id/track. A stream has no JSON response body, so these are added to the
// OpenAPI document as named components (see setup-swagger.ts) for clients to generate types from.
// Nested objects are written out rather than shared, so each converts to one self-contained schema.

const ETA_PHASES = [
  'awaiting_restaurant',
  'preparing',
  'finding_rider',
  'rider_to_restaurant',
  'out_for_delivery',
  'delivered',
  'cancelled',
] as const;

const latLng = () => z.object({ lat: z.number(), lng: z.number() });

// The `data` of every event except `end`: always the whole picture, never a delta.
export const trackingStateSchema = z.object({
  order_id: z.uuid(),
  status: z.enum(OrderStatus),
  payment_status: z.enum(PaymentStatus),
  rider_id: z.uuid().nullable(),
  rider_location: z
    .object({
      lat: z.number(),
      lng: z.number(),
      heading: z.number().optional(),
      speed: z.number().optional().describe('Metres per second'),
      updated_at: z.iso.datetime().describe('When the server received the position'),
      stale: z.boolean().describe('Older than the offline limit: the last known spot, not used for the ETA'),
    })
    .nullable()
    .describe('Null until a rider is assigned and has reported a position'),
  eta_seconds: z.number().int().nullable().describe('0 once delivered, null when cancelled'),
  eta_at: z.iso.datetime().nullable(),
  phase: z.enum(ETA_PHASES),
  pickup: latLng(),
  dropoff: latLng(),
  updated_at: z.iso.datetime(),
});

// The `data` of the final `end` event, sent just before the server closes the stream.
export const trackingEndSchema = z.object({
  order_id: z.uuid(),
  status: z.enum(OrderStatus),
});

assertSameShape<Equal<(typeof ETA_PHASES)[number], EtaPhase>>();
assertSameShape<Equal<z.infer<typeof trackingStateSchema>, TrackingState>>();
