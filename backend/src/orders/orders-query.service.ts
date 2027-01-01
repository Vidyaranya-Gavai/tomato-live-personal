import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { AppException } from '../common/errors/app.exception.js';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.js';
import { PrismaService } from '../db/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { capacitiesOf, partiesOf } from './order-state-machine.js';
import { type OrderEventJson, type OrderListJson, toOrderEventJson, toOrderListItemJson } from './order.mapper.js';
import type { ListOrdersQuery } from './orders.schemas.js';

// Where the next page starts: the creation time and id of the last order shown. Orders are listed
// newest first, and the id breaks the tie between orders created in the same millisecond.
const orderCursor = z.object({ t: z.iso.datetime(), id: z.uuid() });

// What a caller may list, by who they are. Everything else about the query only narrows this.
function scopeOf(user: AuthUser): Prisma.OrderWhereInput {
  switch (user.role) {
    case 'CUSTOMER':
      return { customerId: user.id };
    case 'RESTAURANT':
      return { restaurant: { ownerUserId: user.id } };
    case 'RIDER':
      return { riderId: user.id };
    case 'ADMIN':
      return {};
  }
}

@Injectable()
export class OrdersQueryService {
  constructor(private readonly prisma: PrismaService) {}

  // The caller's orders, newest first: a customer's own, a restaurant's (across the restaurants they own),
  // a rider's assigned ones, or every order for an admin.
  async list(user: AuthUser, query: ListOrdersQuery): Promise<OrderListJson> {
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, orderCursor);

    const rows = await this.prisma.order.findMany({
      where: {
        AND: [
          scopeOf(user),
          query.status ? { status: { in: query.status } } : {},
          query.restaurant_id ? { restaurantId: query.restaurant_id } : {},
          query.rider_id ? { riderId: query.rider_id } : {},
          after
            ? { OR: [{ createdAt: { lt: new Date(after.t) } }, { createdAt: new Date(after.t), id: { lt: after.id } }] }
            : {},
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      include: { restaurant: { select: { name: true } } },
    });

    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      orders: page.map(toOrderListItemJson),
      next_cursor: rows.length > query.limit && last ? encodeCursor({ t: last.createdAt.toISOString(), id: last.id }) : null,
    };
  }

  // The order's timeline, oldest first, visible to the same people as the order itself (so anyone else,
  // and an id that is not an order, gets the same 404).
  async events(user: AuthUser, orderId: string): Promise<{ events: OrderEventJson[] }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { customerId: true, riderId: true, restaurant: { select: { ownerUserId: true } } },
    });
    const capacities = order ? capacitiesOf(user, partiesOf(order)) : undefined;
    if (!capacities || capacities.size === 0) throw new AppException('NOT_FOUND', 'Order not found');

    const rows = await this.prisma.orderEvent.findMany({
      where: { orderId },
      orderBy: { id: 'asc' },
      include: { actor: { select: { role: true } } },
    });
    const isAdmin = capacities.has('admin');
    return { events: rows.map((row) => toOrderEventJson(row, isAdmin)) };
  }
}
