import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppException } from '../common/errors/app.exception.js';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.js';
import { PrismaService } from '../db/prisma.service.js';
import { type MenuItem, Prisma, type Restaurant } from '../generated/prisma/client.js';
import { paiseToDecimal, toPaise } from '../orders/pricing.js';
import {
  type CreateMenuItemBody,
  type ListRestaurantsQuery,
  MAX_MENU_ITEMS,
  type UpdateMenuItemBody,
  type UpdateRestaurantBody,
} from './restaurants.schemas.js';

// What the API returns. The shapes are described to clients in restaurants.responses.ts, which
// checks at compile time that it says exactly this.
export type RestaurantJson = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  avg_prep_min: number;
  is_open: boolean;
};

// Flattened, so it is one plain object type rather than an intersection (restaurants.responses.ts compares exactly).
type Flat<T> = { [K in keyof T]: T[K] };

export type RestaurantListItemJson = Flat<RestaurantJson & { distance_m: number | null }>;

export type MenuItemJson = {
  id: string;
  restaurant_id: string;
  name: string;
  description: string;
  price: number;
  is_available: boolean;
  sort_order: number;
};

export type RestaurantWithMenuJson = Flat<RestaurantJson & { menu: MenuItemJson[] }>;

export type RestaurantListJson = { restaurants: RestaurantListItemJson[]; next_cursor: string | null };

const toRestaurantJson = (row: Restaurant): RestaurantJson => ({
  id: row.id,
  name: row.name,
  lat: row.lat,
  lng: row.lng,
  avg_prep_min: row.avgPrepMin,
  is_open: row.isOpen,
});

const toMenuItemJson = (row: MenuItem): MenuItemJson => ({
  id: row.id,
  restaurant_id: row.restaurantId,
  name: row.name,
  description: row.description,
  // numeric(10,2) -> number: safe, two decimals and far below 2^53.
  price: Number(row.price),
  is_available: row.isAvailable,
  sort_order: row.sortOrder,
});

// A menu reads in the order the owner arranged it; the rest only keeps equal positions stable.
const MENU_ORDER = [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] as const;

const notFound = () => new AppException('NOT_FOUND', 'Restaurant not found');

// Where the next page of the public list starts: the sort value of the last row shown (its distance
// from the caller, or its lower-cased name when no position was given) and its id as tiebreaker.
const distanceCursor = z.object({ k: z.number(), id: z.uuid() });
const nameCursor = z.object({ k: z.string(), id: z.uuid() });

const EARTH_RADIUS_M = 6_371_000;

@Injectable()
export class RestaurantsService {
  constructor(private readonly prisma: PrismaService) {}

  // Open restaurants that have something to order, nearest first when the caller gives a position,
  // otherwise by name. A restaurant with an empty menu is left out: there is nothing to show for it.
  async list(query: ListRestaurantsQuery): Promise<RestaurantListJson> {
    const near = query.near_lat !== undefined && query.near_lng !== undefined ? { lat: query.near_lat, lng: query.near_lng } : null;

    // Same formula as haversineMeters in common/geo.ts, evaluated by the database so the list can be
    // ordered and paged by distance.
    const sortKey = near
      ? Prisma.sql`2 * ${EARTH_RADIUS_M}::float8 * asin(least(1, sqrt(
          power(sin(radians(r.lat - ${near.lat}::float8) / 2), 2)
          + cos(radians(${near.lat}::float8)) * cos(radians(r.lat)) * power(sin(radians(r.lng - ${near.lng}::float8) / 2), 2))))`
      : Prisma.sql`lower(r.name)`;

    let after = Prisma.empty;
    if (query.cursor !== undefined) {
      if (near) {
        const { k, id } = decodeCursor(query.cursor, distanceCursor);
        after = Prisma.sql`WHERE (t.sort_key, t.id) > (${k}::float8, ${id}::uuid)`;
      } else {
        const { k, id } = decodeCursor(query.cursor, nameCursor);
        after = Prisma.sql`WHERE (t.sort_key, t.id) > (${k}::text, ${id}::uuid)`;
      }
    }

    const rows = await this.prisma.$queryRaw<
      { id: string; name: string; lat: number; lng: number; avg_prep_min: number; is_open: boolean; sort_key: number | string }[]
    >`
      SELECT * FROM (
        SELECT r.id, r.name, r.lat, r.lng, r.avg_prep_min, r.is_open, ${sortKey} AS sort_key
        FROM restaurants r
        WHERE r.is_open
          AND EXISTS (SELECT 1 FROM menu_items m WHERE m.restaurant_id = r.id AND m.is_available)
      ) t
      ${after}
      ORDER BY t.sort_key, t.id
      LIMIT ${query.limit + 1}`;

    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      restaurants: page.map((row) => ({
        id: row.id,
        name: row.name,
        lat: row.lat,
        lng: row.lng,
        avg_prep_min: row.avg_prep_min,
        is_open: row.is_open,
        distance_m: near ? Math.round(Number(row.sort_key)) : null,
      })),
      next_cursor: rows.length > query.limit && last ? encodeCursor({ k: last.sort_key, id: last.id }) : null,
    };
  }

  // One restaurant with the dishes a customer can order now. A closed one is still shown (as closed),
  // so a customer who followed a link learns why they cannot order.
  async get(id: string): Promise<RestaurantWithMenuJson> {
    const row = await this.prisma.restaurant.findUnique({
      where: { id },
      include: { menuItems: { where: { isAvailable: true }, orderBy: [...MENU_ORDER] } },
    });
    if (!row) throw notFound();
    return { ...toRestaurantJson(row), menu: row.menuItems.map(toMenuItemJson) };
  }

  // The caller's own restaurants with every item, sold out ones included.
  async mine(ownerUserId: string): Promise<{ restaurants: RestaurantWithMenuJson[] }> {
    const rows = await this.prisma.restaurant.findMany({
      where: { ownerUserId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { menuItems: { orderBy: [...MENU_ORDER] } },
    });
    return { restaurants: rows.map((row) => ({ ...toRestaurantJson(row), menu: row.menuItems.map(toMenuItemJson) })) };
  }

  // Someone else's restaurant and a restaurant that does not exist are the same 404.
  async update(ownerUserId: string, id: string, body: UpdateRestaurantBody): Promise<RestaurantJson> {
    const changed = await this.prisma.restaurant.updateMany({
      where: { id, ownerUserId },
      data: { name: body.name, avgPrepMin: body.avg_prep_min, isOpen: body.is_open },
    });
    if (changed.count === 0) throw notFound();
    return toRestaurantJson(await this.prisma.restaurant.findUniqueOrThrow({ where: { id } }));
  }

  async createMenuItem(ownerUserId: string, restaurantId: string, body: CreateMenuItemBody): Promise<MenuItemJson> {
    // Under a lock on the restaurant row, so two requests at once cannot both pass the size check or
    // both take the same place at the end of the menu.
    return this.prisma.$transaction(async (tx) => {
      const [owned] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM restaurants WHERE id = ${restaurantId}::uuid AND owner_user_id = ${ownerUserId}::uuid FOR UPDATE`;
      if (!owned) throw notFound();

      const { _count: count, _max: max } = await tx.menuItem.aggregate({
        where: { restaurantId },
        _count: true,
        _max: { sortOrder: true },
      });
      if (count >= MAX_MENU_ITEMS) {
        throw new AppException('CONFLICT', `A menu can hold at most ${MAX_MENU_ITEMS} items`, { max_items: MAX_MENU_ITEMS });
      }

      const row = await tx.menuItem.create({
        data: {
          restaurantId,
          name: body.name,
          description: body.description,
          price: paiseToDecimal(toPaise(body.price)),
          isAvailable: body.is_available,
          sortOrder: body.sort_order ?? (max.sortOrder ?? 0) + 1,
        },
      });
      return toMenuItemJson(row);
    });
  }

  async updateMenuItem(ownerUserId: string, restaurantId: string, itemId: string, body: UpdateMenuItemBody): Promise<MenuItemJson> {
    const changed = await this.prisma.menuItem.updateMany({
      where: { id: itemId, restaurantId, restaurant: { ownerUserId } },
      data: {
        name: body.name,
        description: body.description,
        price: body.price === undefined ? undefined : paiseToDecimal(toPaise(body.price)),
        isAvailable: body.is_available,
        sortOrder: body.sort_order,
      },
    });
    if (changed.count === 0) throw new AppException('NOT_FOUND', 'Menu item not found');
    return toMenuItemJson(await this.prisma.menuItem.findUniqueOrThrow({ where: { id: itemId } }));
  }

  // Orders already placed keep their own copy of the name and price, so deleting is safe.
  async deleteMenuItem(ownerUserId: string, restaurantId: string, itemId: string): Promise<void> {
    const deleted = await this.prisma.menuItem.deleteMany({ where: { id: itemId, restaurantId, restaurant: { ownerUserId } } });
    if (deleted.count === 0) throw new AppException('NOT_FOUND', 'Menu item not found');
  }
}
