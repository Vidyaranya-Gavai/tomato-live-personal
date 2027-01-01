import { Injectable } from '@nestjs/common';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../db/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { hashRequest } from './idempotency.js';
import { type MenuRow, priceMenuLines, type RequestedLine } from './menu-pricing.js';
import { type OrderJson, toOrderJson } from './order.mapper.js';
import type { CreateOrderBody } from './orders.schemas.js';
import { paiseToDecimal, type PricedOrder, priceOrder, toPaise } from './pricing.js';

export interface CreateOrderResult {
  status: number;
  body: OrderJson;
  // True when this is the stored answer to an earlier request with the same key.
  replayed: boolean;
}

type Tx = Prisma.TransactionClient;

// Waiting duplicates hold a connection while the first request finishes, so give
// the transaction room under load (Prisma's defaults are 2 s and 5 s).
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

@Injectable()
export class OrdersService {
  constructor(private readonly prisma: PrismaService) {}

  // Creates the order, or replays the earlier result for the same Idempotency-Key.
  //
  // Everything happens in ONE transaction, and the key is claimed first with
  // INSERT ... ON CONFLICT DO NOTHING, never "look it up, then insert":
  //  - First request: the insert succeeds, so it owns the key, creates the order and
  //    stores the response on the key row, all committed together.
  //  - A concurrent duplicate: its insert WAITS on the row lock. When the first
  //    commits, the insert does nothing and the duplicate replays the stored response.
  //    If the first fails and rolls back, the key never existed and the duplicate
  //    simply proceeds as the owner.
  //  - A later duplicate: same as above, with no waiting.
  // Same key with a different body is a client bug, answered 422.
  // Only `tx` may be used inside: a second pooled connection held while this one
  // waits could exhaust the pool.
  async createOrder(customerId: string, key: string, body: CreateOrderBody): Promise<CreateOrderResult> {
    // Hash what the schema accepted (unknown fields dropped), not the raw bytes, so
    // key order and ignored fields do not make the same request look different.
    const requestHash = hashRequest(body);

    return this.prisma.$transaction(async (tx) => {
      const claim = await tx.idempotencyKey.createMany({
        data: [{ customerId, key, requestHash }],
        skipDuplicates: true,
      });

      if (claim.count === 0) {
        const existing = await tx.idempotencyKey.findUniqueOrThrow({
          where: { customerId_key: { customerId, key } },
        });
        if (existing.requestHash !== requestHash) {
          throw new AppException(
            'IDEMPOTENCY_KEY_REUSED',
            'This Idempotency-Key was already used with a different request body',
          );
        }
        if (!existing.response) {
          // Cannot normally happen: the response is written in the same transaction as the key.
          throw new AppException('CONFLICT', 'The original request is still being processed');
        }
        return { status: existing.responseCode ?? 201, body: existing.response as unknown as OrderJson, replayed: true };
      }

      const customer = await tx.user.findUnique({ where: { id: customerId } });
      if (!customer) throw new AppException('UNAUTHENTICATED', 'Account no longer exists');

      const restaurant = await tx.restaurant.findUnique({ where: { id: body.restaurant_id } });
      if (!restaurant) {
        throw new AppException('NOT_FOUND', 'Restaurant not found', { restaurant_id: body.restaurant_id });
      }

      // A closed restaurant takes no new orders. Throwing rolls the whole transaction back, the
      // idempotency key included, so the same key works once the restaurant has reopened.
      if (!restaurant.isOpen) {
        throw new AppException('RESTAURANT_CLOSED', 'This restaurant is not taking orders right now', {
          restaurant_id: restaurant.id,
        });
      }

      const dropoff =
        body.dropoff ??
        (customer.defaultLat !== null && customer.defaultLng !== null
          ? { lat: customer.defaultLat, lng: customer.defaultLng }
          : undefined);
      if (!dropoff) {
        throw new AppException('VALIDATION_FAILED', 'Request validation failed', {
          errors: [{ field: 'dropoff', message: 'Provide a drop-off location, or save a default one on your account' }],
        });
      }

      const { items, totalPaise } = await this.price(tx, restaurant.id, body);

      const order = await tx.order.create({
        data: {
          customerId,
          restaurantId: restaurant.id,
          items: items as unknown as Prisma.InputJsonValue,
          total: paiseToDecimal(totalPaise),
          pickupLat: restaurant.lat,
          pickupLng: restaurant.lng,
          dropoffLat: dropoff.lat,
          dropoffLng: dropoff.lng,
          events: { create: { type: 'ORDER_PLACED', toStatus: 'PLACED', actorId: customerId } },
        },
      });

      const response = toOrderJson(order);
      await tx.idempotencyKey.update({
        where: { customerId_key: { customerId, key } },
        data: { orderId: order.id, responseCode: 201, response: response as unknown as Prisma.InputJsonValue },
      });
      return { status: 201, body: response, replayed: false };
    }, TX_OPTIONS);
  }

  // Prices the order from the restaurant's menu when its lines name menu items, and from the caller's
  // own prices when they do not. Mixing the two is refused: either every price comes from the menu or
  // none does, so a client can never slip a price of its own into a menu order.
  private async price(tx: Tx, restaurantId: string, body: CreateOrderBody): Promise<PricedOrder> {
    const lines = body.items ?? [];
    const onMenu = lines.filter((line) => line.menu_item_id !== undefined);
    if (onMenu.length === 0) return priceOrder(body);

    if (onMenu.length !== lines.length) {
      const firstCustom = lines.findIndex((line) => line.menu_item_id === undefined);
      throw new AppException('VALIDATION_FAILED', 'Request validation failed', {
        errors: [
          {
            field: `items[${firstCustom}]`,
            message: 'Order either menu items (menu_item_id) or custom items (name and price), not both',
          },
        ],
      });
    }

    const requested: RequestedLine[] = onMenu.map((line) => ({
      menuItemId: line.menu_item_id!.toLowerCase(),
      quantity: line.quantity ?? line.qty ?? 1,
    }));
    // Only this restaurant's rows: an id from another menu is simply not found, like an unknown one.
    const rows = await tx.menuItem.findMany({
      where: { restaurantId, id: { in: [...new Set(requested.map((line) => line.menuItemId))] } },
      select: { id: true, name: true, price: true, isAvailable: true },
    });
    const menu = new Map<string, MenuRow>(
      rows.map((row) => [row.id, { id: row.id, name: row.name, pricePaise: toPaise(Number(row.price)), isAvailable: row.isAvailable }]),
    );
    return priceMenuLines(requested, menu);
  }
}
