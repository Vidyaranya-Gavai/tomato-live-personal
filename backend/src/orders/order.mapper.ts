import type { Order, OrderEvent } from '../generated/prisma/client.js';
import type { OrderStatus, PaymentStatus, Role } from '../generated/prisma/enums.js';
import type { OrderItem } from './pricing.js';

// What the API returns for an order. Always includes id, status and total.
export interface OrderJson {
  id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  restaurant_id: string;
  customer_id: string;
  rider_id: string | null;
  items: OrderItem[];
  pickup: { lat: number; lng: number };
  dropoff: { lat: number; lng: number };
  eta_seconds: number | null;
  cancel_reason: string | null;
  created_at: string;
  accepted_at: string | null;
  ready_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
}

const iso = (date: Date | null) => (date ? date.toISOString() : null);

export function toOrderJson(order: Order): OrderJson {
  return {
    id: order.id,
    status: order.status,
    payment_status: order.paymentStatus,
    // numeric(10,2) -> number. Safe: two decimals and well under 2^53.
    total: Number(order.total),
    restaurant_id: order.restaurantId,
    customer_id: order.customerId,
    rider_id: order.riderId,
    items: order.items as unknown as OrderItem[],
    pickup: { lat: order.pickupLat, lng: order.pickupLng },
    dropoff: { lat: order.dropoffLat, lng: order.dropoffLng },
    eta_seconds: order.etaSeconds,
    cancel_reason: order.cancelReason,
    created_at: order.createdAt.toISOString(),
    accepted_at: iso(order.acceptedAt),
    ready_at: iso(order.readyAt),
    picked_up_at: iso(order.pickedUpAt),
    delivered_at: iso(order.deliveredAt),
    cancelled_at: iso(order.cancelledAt),
  };
}

// One order in a list: the order as `GET /api/orders/:id` gives it, plus the restaurant's name, so a
// screen of orders needs no second request per row.
// (Written out as one object type rather than an intersection: the response schema checks for an exact match.)
type WithRestaurantName = OrderJson & { restaurant_name: string };
export type OrderListItemJson = { [K in keyof WithRestaurantName]: WithRestaurantName[K] };

export const toOrderListItemJson = (order: Order & { restaurant: { name: string } }): OrderListItemJson => ({
  ...toOrderJson(order),
  restaurant_name: order.restaurant.name,
});

export type OrderListJson = { orders: OrderListItemJson[]; next_cursor: string | null };

// One line of an order's timeline.
export interface OrderEventJson {
  id: number;
  type: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus | null;
  // Who did it; null when the system did (dispatch, offer timeouts, the payment provider).
  actor_role: Role | null;
  // The event's details (which rider was offered, at what distance, the payment id). Only admins get
  // them: a customer or restaurant must not learn which riders were approached, or payment internals.
  payload: Record<string, unknown> | null;
  created_at: string;
}

export const toOrderEventJson = (
  event: OrderEvent & { actor: { role: Role } | null },
  includePayload: boolean,
): OrderEventJson => ({
  id: event.id,
  type: event.type,
  from_status: event.fromStatus,
  to_status: event.toStatus,
  actor_role: event.actor?.role ?? null,
  payload: includePayload ? ((event.payload as Record<string, unknown> | null) ?? null) : null,
  created_at: event.createdAt.toISOString(),
});
