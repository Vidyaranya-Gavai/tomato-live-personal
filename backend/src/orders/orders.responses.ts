import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import { OrderStatus, PaymentStatus } from '../generated/prisma/enums.js';
import type { OrderJson } from './order.mapper.js';
import type { OrderItem } from './pricing.js';

// Response schemas for the OpenAPI document; the checks at the bottom keep them identical to
// what the code returns.

export const pointSchema = z.object({ lat: z.number(), lng: z.number() }).meta({ id: 'Point' });

export const orderItemSchema = z
  .object({
    name: z.string(),
    quantity: z.number().int(),
    price: z.number().describe('Unit price in rupees'),
  })
  .meta({ id: 'OrderItem' });

const timestamp = z.iso.datetime();

export const orderSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(OrderStatus),
    payment_status: z.enum(PaymentStatus),
    total: z.number().describe('Rupees, two decimals'),
    restaurant_id: z.uuid(),
    customer_id: z.uuid(),
    rider_id: z.uuid().nullable(),
    items: z.array(orderItemSchema),
    pickup: pointSchema,
    dropoff: pointSchema,
    eta_seconds: z.number().int().nullable().describe('The ETA promised when the restaurant accepted'),
    cancel_reason: z.string().nullable(),
    created_at: timestamp,
    accepted_at: timestamp.nullable(),
    ready_at: timestamp.nullable(),
    picked_up_at: timestamp.nullable(),
    delivered_at: timestamp.nullable(),
    cancelled_at: timestamp.nullable(),
  })
  .meta({ id: 'Order' });

assertSameShape<Equal<z.infer<typeof orderItemSchema>, OrderItem>>();
assertSameShape<Equal<z.infer<typeof orderSchema>, OrderJson>>();
