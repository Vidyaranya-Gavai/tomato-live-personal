import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { PrismaService } from '../src/db/prisma.service.js';

// Placing orders from a restaurant's menu. Runs against the real Postgres and Redis in .env, which
// must have EVAL_ENDPOINTS_ENABLED=true. Everything it creates is removed afterwards.
describe('ordering from a menu (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;

  let customers: { id: string; token: string }[];
  let shop: { id: string; token: string; ownerId: string };
  let other: { id: string; token: string; ownerId: string };
  let naan: string;
  let paneer: string;
  let soldOut: string;
  let otherShopDish: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const place = (body: object, key: string | undefined = randomUUID(), token = customers[0]!.token) => {
    const req = http.post('/api/orders').set(auth(token));
    if (key !== undefined) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const orderCount = (customerId: string) => prisma.order.count({ where: { customerId } });
  const setOpen = (isOpen: boolean) => prisma.restaurant.update({ where: { id: shop.id }, data: { isOpen } });
  const addDish = async (restaurant: { id: string; token: string }, body: object) =>
    (await http.post(`/api/restaurants/${restaurant.id}/menu-items`).set(auth(restaurant.token)).send(body).expect(201)).body.id as string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    http = request(app.getHttpServer());

    const actors = await http.post('/api/eval/actors').send({ restaurants: 2, customers: 2, near: { lat: -30, lng: 140 } }).expect(201);
    customers = actors.body.customers;
    const made = actors.body.restaurants as { id: string; token: string }[];
    const owned = await prisma.restaurant.findMany({ where: { id: { in: made.map((r) => r.id) } }, select: { id: true, ownerUserId: true } });
    const ownerOf = (id: string) => owned.find((r) => r.id === id)!.ownerUserId;
    shop = { ...made[0]!, ownerId: ownerOf(made[0]!.id) };
    other = { ...made[1]!, ownerId: ownerOf(made[1]!.id) };

    naan = await addDish(shop, { name: 'Naan', price: 30 });
    paneer = await addDish(shop, { name: 'Paneer Tikka', price: 250.5 });
    soldOut = await addDish(shop, { name: 'Dal Makhani', price: 180, is_available: false });
    otherShopDish = await addDish(other, { name: 'Pizza', price: 400 });
  });

  afterAll(async () => {
    const customerIds = (customers ?? []).map((c) => c.id);
    const restaurantIds = [shop?.id, other?.id].filter((id): id is string => id !== undefined);
    const userIds = [...customerIds, shop?.ownerId, other?.ownerId].filter((id): id is string => id !== undefined);

    await prisma.orderEvent.deleteMany({ where: { order: { customerId: { in: customerIds } } } });
    await prisma.order.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.idempotencyKey.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  describe('a menu order', () => {
    it('is priced from the menu: name and price come from the restaurant, the total is summed in paise', async () => {
      const res = await place({
        restaurant_id: shop.id,
        items: [
          { menu_item_id: naan, quantity: 2 },
          { menu_item_id: paneer, quantity: 1 },
        ],
      }).expect(201);

      expect(res.body).toMatchObject({
        status: 'PLACED',
        payment_status: 'PENDING',
        total: 310.5,
        restaurant_id: shop.id,
        items: [
          { name: 'Naan', quantity: 2, price: 30 },
          { name: 'Paneer Tikka', quantity: 1, price: 250.5 },
        ],
      });
      const row = await prisma.order.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(Number(row.total)).toBe(310.5);
    });

    it('ignores a name, price or total the client sends for a menu line', async () => {
      const res = await place({
        restaurant_id: shop.id,
        total: 1,
        items: [{ menu_item_id: naan, quantity: 1, name: 'Free naan', price: 0.01 }],
      }).expect(201);

      expect(res.body.total).toBe(30);
      expect(res.body.items).toEqual([{ name: 'Naan', quantity: 1, price: 30 }]);
    });

    it('accepts qty for quantity, and a line with neither means one', async () => {
      const res = await place({ restaurant_id: shop.id, items: [{ menu_item_id: naan, qty: 3 }, { menu_item_id: paneer }] }).expect(201);
      expect(res.body.total).toBe(340.5);
    });

    it('accepts an upper-case id', async () => {
      const res = await place({ restaurant_id: shop.id, items: [{ menu_item_id: naan.toUpperCase(), quantity: 1 }] }).expect(201);
      expect(res.body.total).toBe(30);
    });

    it('merges the same dish on two lines into one, in the order first seen', async () => {
      const res = await place({
        restaurant_id: shop.id,
        items: [
          { menu_item_id: naan, quantity: 1 },
          { menu_item_id: paneer, quantity: 1 },
          { menu_item_id: naan, quantity: 2 },
        ],
      }).expect(201);

      expect(res.body.items).toEqual([
        { name: 'Naan', quantity: 3, price: 30 },
        { name: 'Paneer Tikka', quantity: 1, price: 250.5 },
      ]);
      expect(res.body.total).toBe(340.5);
    });

    it('takes drop-off from the customer’s saved location, like any other order', async () => {
      const res = await place({ restaurant_id: shop.id, items: [{ menu_item_id: naan, quantity: 1 }] }).expect(201);
      const customer = await prisma.user.findUniqueOrThrow({ where: { id: customers[0]!.id } });
      expect(res.body.dropoff).toEqual({ lat: customer.defaultLat, lng: customer.defaultLng });
    });

    it('records the same timeline as any other order', async () => {
      const res = await place({ restaurant_id: shop.id, items: [{ menu_item_id: naan, quantity: 1 }] }).expect(201);
      const row = await prisma.order.findUniqueOrThrow({ where: { id: res.body.id }, include: { events: true } });
      expect(row.events).toHaveLength(1);
      expect(row.events[0]).toMatchObject({ type: 'ORDER_PLACED', toStatus: 'PLACED', actorId: customers[0]!.id });
    });

    it('returns the same order for the same Idempotency-Key, and does not place a second one', async () => {
      const key = randomUUID();
      const body = { restaurant_id: shop.id, items: [{ menu_item_id: paneer, quantity: 2 }] };
      const before = await orderCount(customers[0]!.id);

      const first = await place(body, key).expect(201);
      const again = await place(body, key).expect(201);

      expect(again.body.id).toBe(first.body.id);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(await orderCount(customers[0]!.id)).toBe(before + 1);
    });
  });

  describe('prices can change, orders do not', () => {
    it('keeps the price an order was placed at when the menu changes afterwards', async () => {
      const dish = await addDish(shop, { name: 'Seasonal thali', price: 200 });
      const placed = await place({ restaurant_id: shop.id, items: [{ menu_item_id: dish, quantity: 2 }] }).expect(201);
      expect(placed.body.total).toBe(400);

      await http.patch(`/api/restaurants/${shop.id}/menu-items/${dish}`).set(auth(shop.token)).send({ price: 250 }).expect(200);

      const reread = await http.get(`/api/orders/${placed.body.id}`).set(auth(customers[0]!.token)).expect(200);
      expect(reread.body.total).toBe(400);
      expect(reread.body.items).toEqual([{ name: 'Seasonal thali', quantity: 2, price: 200 }]);

      const next = await place({ restaurant_id: shop.id, items: [{ menu_item_id: dish, quantity: 2 }] }).expect(201);
      expect(next.body.total).toBe(500);
    });

    it('keeps an order whose dish was later removed from the menu', async () => {
      const dish = await addDish(shop, { name: 'One day special', price: 99 });
      const placed = await place({ restaurant_id: shop.id, items: [{ menu_item_id: dish, quantity: 1 }] }).expect(201);

      await http.delete(`/api/restaurants/${shop.id}/menu-items/${dish}`).set(auth(shop.token)).expect(204);

      const reread = await http.get(`/api/orders/${placed.body.id}`).set(auth(customers[0]!.token)).expect(200);
      expect(reread.body.items).toEqual([{ name: 'One day special', quantity: 1, price: 99 }]);
    });
  });

  describe('a line the menu cannot fill', () => {
    const errorsOf = (res: { body: { error: { code: string; details: { errors: { field: string; message: string }[] } } } }) =>
      res.body.error.details.errors;

    it('refuses a dish that is sold out, naming the line and the dish', async () => {
      const before = await orderCount(customers[1]!.id);
      const res = await place({ restaurant_id: shop.id, items: [{ menu_item_id: soldOut, quantity: 1 }] }, randomUUID(), customers[1]!.token).expect(400);

      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(errorsOf(res)).toEqual([{ field: 'items[0].menu_item_id', message: '"Dal Makhani" is not available right now' }]);
      expect(await orderCount(customers[1]!.id)).toBe(before);
    });

    it('refuses an id that is not on any menu', async () => {
      const res = await place({ restaurant_id: shop.id, items: [{ menu_item_id: randomUUID(), quantity: 1 }] }).expect(400);
      expect(errorsOf(res)).toEqual([{ field: 'items[0].menu_item_id', message: "This item is not on the restaurant's menu" }]);
    });

    it('refuses a dish from another restaurant in just the same words, so ids cannot be used to probe other menus', async () => {
      const foreign = await place({ restaurant_id: shop.id, items: [{ menu_item_id: otherShopDish, quantity: 1 }] }).expect(400);
      const unknown = await place({ restaurant_id: shop.id, items: [{ menu_item_id: randomUUID(), quantity: 1 }] }).expect(400);
      expect(errorsOf(foreign)).toEqual(errorsOf(unknown));
    });

    it('reports every bad line at once', async () => {
      const res = await place({
        restaurant_id: shop.id,
        items: [
          { menu_item_id: naan, quantity: 1 },
          { menu_item_id: soldOut, quantity: 1 },
          { menu_item_id: randomUUID(), quantity: 1 },
        ],
      }).expect(400);
      expect(errorsOf(res).map((e) => e.field)).toEqual(['items[1].menu_item_id', 'items[2].menu_item_id']);
    });

    it('refuses more than 100 of one dish, counting the lines that were merged', async () => {
      const res = await place({
        restaurant_id: shop.id,
        items: [
          { menu_item_id: naan, quantity: 60 },
          { menu_item_id: naan, quantity: 60 },
        ],
      }).expect(400);
      expect(errorsOf(res)).toEqual([{ field: 'items[0].quantity', message: '"Naan": at most 100 in one order' }]);
    });

    it('refuses an id that is not a uuid, and a quantity of 0', async () => {
      const badId = await place({ restaurant_id: shop.id, items: [{ menu_item_id: 'naan', quantity: 1 }] }).expect(400);
      expect(errorsOf(badId).map((e) => e.field)).toEqual(['items[0].menu_item_id']);
      const zero = await place({ restaurant_id: shop.id, items: [{ menu_item_id: naan, quantity: 0 }] }).expect(400);
      expect(errorsOf(zero).map((e) => e.field)).toEqual(['items[0].quantity']);
    });

    it('refuses an order that mixes menu lines with custom ones', async () => {
      const before = await orderCount(customers[0]!.id);
      const res = await place({
        restaurant_id: shop.id,
        items: [
          { menu_item_id: naan, quantity: 1 },
          { name: 'Secret dish', quantity: 1, price: 5 },
        ],
      }).expect(400);

      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(errorsOf(res)[0]).toMatchObject({ field: 'items[1]' });
      expect(await orderCount(customers[0]!.id)).toBe(before);
    });

    it('does not let a refused order use up its Idempotency-Key', async () => {
      const key = randomUUID();
      await place({ restaurant_id: shop.id, items: [{ menu_item_id: soldOut, quantity: 1 }] }, key).expect(400);
      // The same key, now with an order that works.
      const ok = await place({ restaurant_id: shop.id, items: [{ menu_item_id: naan, quantity: 1 }] }, key).expect(201);
      expect(ok.body.total).toBe(30);
    });
  });

  describe('an order placed with another restaurant’s id in the body', () => {
    it('prices a dish only from the restaurant being ordered from', async () => {
      // The customer asks `other` for a dish that `other` does sell.
      const res = await place({ restaurant_id: other.id, items: [{ menu_item_id: otherShopDish, quantity: 1 }] }).expect(201);
      expect(res.body).toMatchObject({ restaurant_id: other.id, total: 400, items: [{ name: 'Pizza', quantity: 1, price: 400 }] });
    });
  });

  describe('a closed restaurant', () => {
    afterEach(async () => {
      await setOpen(true);
    });

    it('takes no orders: 409 RESTAURANT_CLOSED, and nothing is placed', async () => {
      await setOpen(false);
      const before = await orderCount(customers[0]!.id);

      const res = await place({ restaurant_id: shop.id, items: [{ menu_item_id: naan, quantity: 1 }] }).expect(409);

      expect(res.body.error).toMatchObject({ code: 'RESTAURANT_CLOSED' });
      expect(res.body.error.request_id).toEqual(expect.any(String));
      expect(await orderCount(customers[0]!.id)).toBe(before);
    });

    it('takes no custom-line orders or bare-total orders either', async () => {
      await setOpen(false);
      await place({ restaurant_id: shop.id, items: [{ name: 'Tea', quantity: 1, price: 10 }] }).expect(409);
      await place({ restaurant_id: shop.id, total: 100 }).expect(409);
      await place({ restaurant_id: shop.id }).expect(409);
    });

    it('lets the same Idempotency-Key through once the restaurant reopens', async () => {
      const key = randomUUID();
      const body = { restaurant_id: shop.id, items: [{ menu_item_id: naan, quantity: 1 }] };

      await setOpen(false);
      await place(body, key).expect(409);

      await setOpen(true);
      const res = await place(body, key).expect(201);
      expect(res.headers['idempotent-replayed']).toBeUndefined();
      expect(res.body.total).toBe(30);
    });

    it('still answers an earlier order’s Idempotency-Key with that order, even while closed', async () => {
      const key = randomUUID();
      const body = { restaurant_id: shop.id, items: [{ menu_item_id: naan, quantity: 1 }] };
      const first = await place(body, key).expect(201);

      await setOpen(false);
      const again = await place(body, key).expect(201);

      expect(again.body.id).toBe(first.body.id);
      expect(again.headers['idempotent-replayed']).toBe('true');
    });
  });

  describe('orders without a menu', () => {
    it('still work exactly as before: custom lines priced by the caller', async () => {
      const res = await place({
        restaurant_id: shop.id,
        items: [
          { name: 'Paneer Tikka', quantity: 2, price: 250 },
          { name: 'Naan', quantity: 4, price: 30 },
        ],
      }).expect(201);

      expect(res.body.total).toBe(620);
      expect(res.body.items).toEqual([
        { name: 'Paneer Tikka', quantity: 2, price: 250 },
        { name: 'Naan', quantity: 4, price: 30 },
      ]);
    });

    it('work at a restaurant with no menu at all', async () => {
      const bare = await prisma.restaurant.create({
        data: { name: 'No menu', lat: -30, lng: 140, ownerUserId: other.ownerId },
        select: { id: true },
      });
      try {
        const res = await place({ restaurant_id: bare.id, total: 120 }).expect(201);
        expect(res.body.total).toBe(120);
      } finally {
        await prisma.orderEvent.deleteMany({ where: { order: { restaurantId: bare.id } } });
        await prisma.order.deleteMany({ where: { restaurantId: bare.id } });
        await prisma.restaurant.delete({ where: { id: bare.id } });
      }
    });
  });
});
