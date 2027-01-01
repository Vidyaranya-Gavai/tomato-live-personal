import { AppException } from '../common/errors/app.exception.js';
import { assertTotalWithinLimit, type OrderItem, type PricedOrder } from './pricing.js';

// Pricing an order from a restaurant's menu: the customer names dishes and quantities, and the
// name and price of every line come from the menu, never from the request. What is read from the
// database and what is decided are kept apart, so the rules here can be tested without one.

export interface RequestedLine {
  menuItemId: string;
  quantity: number;
}

// A menu row as these rules need it. The price is in paise (1/100 rupee).
export interface MenuRow {
  id: string;
  name: string;
  pricePaise: number;
  isAvailable: boolean;
}

// The most of one dish in a single order (the same limit as a line of a caller-priced order).
export const MAX_LINE_QUANTITY = 100;

// `menu` holds the rows of THIS restaurant's menu that match the requested ids: an id that is
// missing from it is either unknown or on another restaurant's menu, and is refused the same way
// either way, so an id cannot be used to probe other menus.
//
// The same dish on two lines is one line with the quantities added. Every problem is reported
// together, each naming the line it is about, so a client can show them all at once.
export function priceMenuLines(requested: readonly RequestedLine[], menu: ReadonlyMap<string, MenuRow>): PricedOrder {
  const merged = new Map<string, { index: number; quantity: number }>();
  requested.forEach((line, index) => {
    const seen = merged.get(line.menuItemId);
    if (seen) seen.quantity += line.quantity;
    else merged.set(line.menuItemId, { index, quantity: line.quantity });
  });

  const errors: { field: string; message: string }[] = [];
  const items: OrderItem[] = [];
  let totalPaise = 0;

  for (const [id, { index, quantity }] of merged) {
    const row = menu.get(id);
    if (!row) {
      errors.push({ field: `items[${index}].menu_item_id`, message: "This item is not on the restaurant's menu" });
    } else if (!row.isAvailable) {
      errors.push({ field: `items[${index}].menu_item_id`, message: `"${row.name}" is not available right now` });
    } else if (quantity > MAX_LINE_QUANTITY) {
      errors.push({ field: `items[${index}].quantity`, message: `"${row.name}": at most ${MAX_LINE_QUANTITY} in one order` });
    } else {
      items.push({ name: row.name, quantity, price: row.pricePaise / 100 });
      totalPaise += row.pricePaise * quantity;
    }
  }

  if (errors.length > 0) throw new AppException('VALIDATION_FAILED', 'Request validation failed', { errors });
  assertTotalWithinLimit(totalPaise);
  return { items, totalPaise };
}
