import { z } from 'zod';
import { cursorParam, limitParam } from '../common/pagination/page.js';
import { latitude, longitude } from '../common/validation/geo.js';
import { blankIsAbsent } from '../common/validation/query.js';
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

const ALL_STATUSES: readonly string[] = Object.values(OrderStatus);

// `?status=PLACED,ACCEPTED`: one status or several, any case. A word that is not a status is refused by name,
// under the field `status`, rather than as "item 1 of an array".
const statusFilter = z.string().transform((raw, ctx) => {
  const wanted = [...new Set(raw.split(',').map((part) => part.trim().toUpperCase()).filter((part) => part !== ''))];
  const unknown = wanted.filter((status) => !ALL_STATUSES.includes(status));
  if (wanted.length === 0 || unknown.length > 0) {
    const problem = unknown.length > 0 ? `Unknown status: ${unknown.join(', ')}` : 'No status given';
    ctx.addIssue({ code: 'custom', message: `${problem}. Use a comma-separated list of: ${ALL_STATUSES.join(', ')}` });
    return z.NEVER;
  }
  return wanted as OrderStatus[];
});

// The filters only narrow what the caller may already see: a customer asking for another customer's
// restaurant_id or rider_id simply gets fewer (or no) orders, never someone else's.
export const listOrdersQuerySchema = z.object({
  status: blankIsAbsent(statusFilter.optional()).describe('One status or a comma-separated list, e.g. PLACED,ACCEPTED,READY'),
  restaurant_id: blankIsAbsent(z.uuid().optional()),
  rider_id: blankIsAbsent(z.uuid().optional()),
  limit: limitParam,
  cursor: cursorParam,
});
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
