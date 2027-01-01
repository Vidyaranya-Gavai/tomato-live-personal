import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import { OrderStatus, PaymentStatus, Role } from '../generated/prisma/enums.js';
import type { OrderEventJson, OrderJson, OrderListItemJson, OrderListJson } from './order.mapper.js';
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

const orderShape = {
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
};

export const orderSchema = z.object(orderShape).meta({ id: 'Order' });

export const orderListItemSchema = z
  .object({ ...orderShape, restaurant_name: z.string() })
  .meta({ id: 'OrderListItem' });

export const orderListSchema = z
  .object({
    orders: z.array(orderListItemSchema),
    next_cursor: z.string().nullable().describe('Pass as `cursor` for the next page; null on the last page'),
  })
  .meta({ id: 'OrderList' });

export const orderEventSchema = z
  .object({
    id: z.number().int(),
    type: z.string().describe('STATUS_CHANGED, ORDER_PLACED, PAYMENT_RECEIVED, OFFER_CREATED, OFFER_EXPIRED, OFFER_REJECTED, RIDER_ASSIGNED, NO_RIDER_AVAILABLE, ...'),
    from_status: z.enum(OrderStatus).nullable(),
    to_status: z.enum(OrderStatus).nullable(),
    actor_role: z.enum(Role).nullable().describe('null when the system did it'),
    payload: z.record(z.string(), z.unknown()).nullable().describe('Details of the event. Admins only; null for everyone else'),
    created_at: timestamp,
  })
  .meta({ id: 'OrderEvent' });

export const orderEventListSchema = z.object({ events: z.array(orderEventSchema) }).meta({ id: 'OrderEventList' });

assertSameShape<Equal<z.infer<typeof orderItemSchema>, OrderItem>>();
assertSameShape<Equal<z.infer<typeof orderSchema>, OrderJson>>();
assertSameShape<Equal<z.infer<typeof orderListItemSchema>, OrderListItemJson>>();
assertSameShape<Equal<z.infer<typeof orderListSchema>, OrderListJson>>();
assertSameShape<Equal<z.infer<typeof orderEventSchema>, OrderEventJson>>();
assertSameShape<Equal<z.infer<typeof orderEventListSchema>, { events: OrderEventJson[] }>>();
