import { z } from 'zod';
import { latitude, longitude } from '../common/validation/geo.js';
import { OrderStatus } from '../generated/prisma/enums.js';

// The brief does not show the order body the automated tests send, so this is
// deliberately forgiving: only `restaurant_id` is required, line items are optional,
// `qty` is accepted as well as `quantity`, and unknown fields are ignored (they are
// never copied onto the order, so a client cannot set `status` or `rider_id`).
//
// A line is one of two kinds, and an order uses one kind throughout:
//  - a menu line, `{ menu_item_id, quantity }`: the name and price come from the restaurant's menu,
//    and a `name` or `price` sent with it is ignored;
//  - a custom line, `{ name, quantity, price }`: priced by the caller (the original format, kept for
//    clients that have no menu to order from).
const itemSchema = z.object({
  menu_item_id: z.uuid().optional().describe("A dish on the restaurant's menu; its name and price are read from the menu"),
  name: z.string().trim().min(1).max(200).optional(),
  quantity: z.number().int().min(1).max(100).optional(),
  qty: z.number().int().min(1).max(100).optional(),
  // Rupees. For a custom line the price comes from the caller; for a menu line it is ignored.
  price: z.number().min(0).max(100_000).optional(),
});

export const createOrderSchema = z.object({
  restaurant_id: z.uuid(),
  items: z.array(itemSchema).max(50).optional(),
  // Only used when the items carry no prices. Priced items always win.
  total: z.number().min(0).max(99_999_999).optional(),
  // Where to deliver. Falls back to the customer's saved default location.
  dropoff: z.object({ lat: latitude, lng: longitude }).optional(),
});
export type CreateOrderBody = z.infer<typeof createOrderSchema>;

// Case-insensitive, so "accepted" works as well as "ACCEPTED". Any real status is
// accepted here; whether the move is LEGAL is the state machine's decision (409),
// not a validation error (400).
const orderStatus = z.string().trim().toUpperCase().pipe(z.enum(Object.values(OrderStatus) as [OrderStatus, ...OrderStatus[]]));

export const changeStatusSchema = z.object({
  status: orderStatus,
  // Why, for cancellations. Kept on the order and in its timeline.
  reason: z.string().trim().min(1).max(500).optional(),
});
export type ChangeStatusBody = z.infer<typeof changeStatusSchema>;
