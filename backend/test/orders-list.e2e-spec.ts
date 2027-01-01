import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { TokenService } from '../src/auth/token.service.js';
import { PrismaService } from '../src/db/prisma.service.js';
import type { OrderStatus } from '../src/generated/prisma/enums.js';
import { LocationStore } from '../src/location/location.store.js';

// The order list and the order timeline, on the real Postgres and Redis in .env (which must have
// EVAL_ENDPOINTS_ENABLED=true). Everything it creates is removed afterwards.
describe('order lists and timelines (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;

  type Actor = { id: string; token: string };
  let customers: Actor[];
  let restaurants: Actor[];
  let riders: Actor[];
  let admin: Actor;
  let spareRestaurantId: string; // a second restaurant owned by restaurants[0]'s owner
  let ownerOfFirst: string;
  const restaurantIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const list = (token: string | undefined, query: Record<string, string | number> = {}) => {
    const req = http.get('/api/orders').query(query);
    return token ? req.set(auth(token)) : req;
  };
  const events = (token: string | undefined, id: string) => {
    const req = http.get(`/api/orders/${id}/events`);
    return token ? req.set(auth(token)) : req;
  };

  // Orders are written straight to the database with chosen creation times, so the order the list
  // must come back in (and the ties in it) is known exactly.
  const START = new Date('2026-06-01T08:00:00.000Z').getTime();
  const at = (seconds: number) => new Date(START + seconds * 1000);
  async function insertOrder(o: { customer: Actor; restaurantId: string; status?: OrderStatus; seconds: number; rider?: Actor }) {
    const row = await prisma.order.create({
      data: {
        id: randomUUID(),
        customerId: o.customer.id,
        restaurantId: o.restaurantId,
        riderId: o.rider?.id ?? null,
        status: o.status ?? 'PLACED',
        items: [{ name: 'Naan', quantity: 1, price: 30 }],
        total: 30,
        pickupLat: 18.5,
        pickupLng: 73.8,
        dropoffLat: 18.51,
        dropoffLng: 73.81,
        createdAt: at(o.seconds),
      },
    });
    return row.id;
  }

  // C0's orders, as [id] in the order the list must return them (newest first, ties by id, larger first).
  let c0Expected: string[];
  const byId = (a: string, b: string) => (a < b ? 1 : -1);
  let idOf: Record<string, string>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    http = request(app.getHttpServer());

    const actors = await http.post('/api/eval/actors').send({ riders: 2, restaurants: 2, customers: 2, near: { lat: 18.5204, lng: 73.8567 } }).expect(201);
    ({ customers, restaurants, riders } = actors.body);
    restaurantIds.push(...restaurants.map((r) => r.id));

    const adminRow = await prisma.user.create({
      data: { role: 'ADMIN', name: 'E2E Admin', email: `e2e-olist-${randomUUID()}@example.test`, passwordHash: '!' },
    });
    admin = { id: adminRow.id, token: (await app.get(TokenService, { strict: false }).issue({ id: adminRow.id, role: 'ADMIN' })).accessToken };

    const first = await prisma.restaurant.findUniqueOrThrow({ where: { id: restaurants[0]!.id } });
    ownerOfFirst = first.ownerUserId;
    const spare = await prisma.restaurant.create({ data: { name: 'Spare kitchen', lat: 18.5, lng: 73.8, ownerUserId: ownerOfFirst } });
    spareRestaurantId = spare.id;
    restaurantIds.push(spareRestaurantId);

    const [c0, c1] = customers as [Actor, Actor];
    const [r0, r1] = restaurantIds as [string, string];
    idOf = {
      delivered: await insertOrder({ customer: c0, restaurantId: r0, status: 'DELIVERED', seconds: 0, rider: riders[0]! }),
      placed: await insertOrder({ customer: c0, restaurantId: r0, status: 'PLACED', seconds: 10 }),
      // three orders in the same instant, at the other restaurant
      tieAccepted: await insertOrder({ customer: c0, restaurantId: r1, status: 'ACCEPTED', seconds: 20 }),
      tieReady: await insertOrder({ customer: c0, restaurantId: r1, status: 'READY', seconds: 20, rider: riders[0]! }),
      tiePlaced: await insertOrder({ customer: c0, restaurantId: r1, status: 'PLACED', seconds: 20 }),
      cancelled: await insertOrder({ customer: c0, restaurantId: r0, status: 'CANCELLED', seconds: 30 }),
      // the other customer's, at the first restaurant and at the spare one
      otherPlaced: await insertOrder({ customer: c1, restaurantId: r0, status: 'PLACED', seconds: 15 }),
      otherSpare: await insertOrder({ customer: c1, restaurantId: spareRestaurantId, status: 'ACCEPTED', seconds: 25, rider: riders[1]! }),
    };
    const ties = [idOf.tieAccepted!, idOf.tieReady!, idOf.tiePlaced!].sort(byId);
    c0Expected = [idOf.cancelled!, ...ties, idOf.placed!, idOf.delivered!];
  });

  afterAll(async () => {
    const customerIds = (customers ?? []).map((c) => c.id);
    const owners = await prisma.restaurant.findMany({ where: { id: { in: restaurantIds } }, select: { ownerUserId: true } });
    const allUsers = [...customerIds, ...(riders ?? []).map((r) => r.id), ...owners.map((o) => o.ownerUserId), admin?.id].filter((id): id is string => Boolean(id));

    await prisma.offer.deleteMany({ where: { order: { customerId: { in: customerIds } } } });
    await prisma.orderEvent.deleteMany({ where: { order: { customerId: { in: customerIds } } } });
    await prisma.order.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.idempotencyKey.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
    await prisma.rider.deleteMany({ where: { id: { in: allUsers } } });
    await prisma.user.deleteMany({ where: { id: { in: allUsers } } });
    await app.get(LocationStore).remove((riders ?? []).map((r) => r.id));
    await app.close();
  });

  describe('GET /api/orders', () => {
    const ids = (res: { body: { orders: { id: string }[] } }) => res.body.orders.map((o) => o.id);

    it('needs a sign-in', async () => {
      const res = await list(undefined).expect(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    describe('as a customer', () => {
      it('lists only their own orders, newest first, and breaks a tie by id', async () => {
        const res = await list(customers[0]!.token).expect(200);
        expect(ids(res)).toEqual(c0Expected);
        expect(res.body.next_cursor).toBeNull();
      });

      it('puts the restaurant’s name on each order, beside everything GET /api/orders/:id gives', async () => {
        const res = await list(customers[0]!.token, { limit: 1 }).expect(200);
        const [order] = res.body.orders;
        const restaurant = await prisma.restaurant.findUniqueOrThrow({ where: { id: order.restaurant_id } });
        expect(order.restaurant_name).toBe(restaurant.name);

        const single = await http.get(`/api/orders/${order.id}`).set(auth(customers[0]!.token)).expect(200);
        const { restaurant_name: _name, ...rest } = order;
        expect(rest).toEqual(single.body);
      });

      it('never shows another customer’s orders, whatever the filters say', async () => {
        const theirs = [idOf.otherPlaced!, idOf.otherSpare!];
        const queries: Record<string, string>[] = [{}, { restaurant_id: restaurantIds[0]! }, { restaurant_id: spareRestaurantId }, { rider_id: riders[1]!.id }, { status: 'PLACED,ACCEPTED' }];
        for (const query of queries) {
          const res = await list(customers[0]!.token, query).expect(200);
          expect(ids(res).filter((id) => theirs.includes(id))).toEqual([]);
        }
        // Asking for the spare restaurant, where only the other customer ordered, gives nothing rather than an error.
        expect(ids(await list(customers[0]!.token, { restaurant_id: spareRestaurantId }).expect(200))).toEqual([]);
      });

      it('filters by one status, several, in any case', async () => {
        const one = await list(customers[0]!.token, { status: 'PLACED' }).expect(200);
        expect(ids(one)).toEqual([idOf.tiePlaced!, idOf.placed!]);

        const several = await list(customers[0]!.token, { status: 'delivered, Cancelled' }).expect(200);
        expect(ids(several)).toEqual([idOf.cancelled!, idOf.delivered!]);
      });

      it('ignores an empty status, restaurant_id and rider_id', async () => {
        const res = await list(customers[0]!.token, { status: '', restaurant_id: '', rider_id: '' }).expect(200);
        expect(ids(res)).toEqual(c0Expected);
      });

      it('filters by restaurant and by rider', async () => {
        const atFirst = await list(customers[0]!.token, { restaurant_id: restaurantIds[0]! }).expect(200);
        expect(ids(atFirst)).toEqual([idOf.cancelled!, idOf.placed!, idOf.delivered!]);

        const withRider = await list(customers[0]!.token, { rider_id: riders[0]!.id }).expect(200);
        expect(ids(withRider).sort()).toEqual([idOf.delivered!, idOf.tieReady!].sort());
      });

      it('combines the filters', async () => {
        const res = await list(customers[0]!.token, { restaurant_id: restaurantIds[1]!, status: 'ACCEPTED,READY' }).expect(200);
        expect(ids(res).sort()).toEqual([idOf.tieAccepted!, idOf.tieReady!].sort());
      });

      it('answers an empty list, not an error, when nothing matches', async () => {
        const res = await list(customers[0]!.token, { status: 'PICKED_UP' }).expect(200);
        expect(res.body).toEqual({ orders: [], next_cursor: null });
      });
    });

    describe('paging', () => {
      it('stops at the limit and hands back a cursor', async () => {
        const res = await list(customers[0]!.token, { limit: 2 }).expect(200);
        expect(ids(res)).toEqual(c0Expected.slice(0, 2));
        expect(res.body.next_cursor).toEqual(expect.any(String));
      });

      it('walks the whole list one order at a time without repeating or skipping any, even inside a tie', async () => {
        for (const limit of [1, 2, 3]) {
          const walked: string[] = [];
          let cursor: string | null = null;
          let pages = 0;
          do {
            const res: { body: { orders: { id: string }[]; next_cursor: string | null } } = await list(customers[0]!.token, {
              limit,
              ...(cursor ? { cursor } : {}),
            }).expect(200);
            walked.push(...ids(res));
            cursor = res.body.next_cursor;
            pages += 1;
          } while (cursor && pages < 20);
          expect(walked, `limit ${limit}`).toEqual(c0Expected);
        }
      });

      it('has no cursor on the page that reaches the end, including when the list fills it exactly', async () => {
        const exact = await list(customers[0]!.token, { limit: c0Expected.length }).expect(200);
        expect(exact.body.next_cursor).toBeNull();
        const short = await list(customers[0]!.token, { limit: c0Expected.length - 1 }).expect(200);
        expect(short.body.next_cursor).not.toBeNull();
      });

      it('keeps one customer’s cursor from showing another customer’s orders', async () => {
        const mine = await list(customers[0]!.token, { limit: 1 }).expect(200);
        const theirs = await list(customers[1]!.token, { cursor: mine.body.next_cursor }).expect(200);
        // the cursor only says where to start; whose orders come back is still decided by who asks
        expect(ids(theirs)).toEqual([idOf.otherSpare!, idOf.otherPlaced!]);
      });

      it.each([
        ['a limit of 0', { limit: 0 }],
        ['a limit of 51', { limit: 51 }],
        ['a status that does not exist', { status: 'SHIPPED' }],
        ['one good status and one that does not exist', { status: 'PLACED,SHIPPED' }],
        ['a restaurant_id that is not a uuid', { restaurant_id: 'nope' }],
        ['a rider_id that is not a uuid', { rider_id: '1' }],
      ])('refuses %s', async (_name, query) => {
        const res = await list(customers[0]!.token, query).expect(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      });

      it('names the status field, and the statuses that exist', async () => {
        const res = await list(customers[0]!.token, { status: 'SHIPPED' }).expect(400);
        expect(res.body.error.details.errors).toEqual([{ field: 'status', message: expect.stringContaining('Unknown status: SHIPPED') }]);
        expect(res.body.error.details.errors[0].message).toContain('PLACED');
      });

      it('refuses a cursor that is not one, and one with the wrong contents', async () => {
        const junk = await list(customers[0]!.token, { cursor: 'not-a-cursor' }).expect(400);
        expect(junk.body.error.details.errors).toEqual([{ field: 'cursor', message: expect.any(String) }]);

        const forged = Buffer.from(JSON.stringify({ t: "2027-01-01'; DROP TABLE orders; --", id: 'x' })).toString('base64url');
        await list(customers[0]!.token, { cursor: forged }).expect(400);
        const wrongShape = Buffer.from(JSON.stringify({ k: 1, id: randomUUID() })).toString('base64url');
        await list(customers[0]!.token, { cursor: wrongShape }).expect(400);
      });
    });

    describe('as a restaurant', () => {
      it('lists the orders of every restaurant the owner has, from every customer', async () => {
        const res = await list(restaurants[0]!.token).expect(200);
        // restaurants[0] owns both the first restaurant and the spare one
        expect(ids(res)).toEqual([idOf.cancelled!, idOf.otherSpare!, idOf.otherPlaced!, idOf.placed!, idOf.delivered!]);
      });

      it('can narrow to one of its restaurants', async () => {
        const res = await list(restaurants[0]!.token, { restaurant_id: spareRestaurantId }).expect(200);
        expect(ids(res)).toEqual([idOf.otherSpare!]);
      });

      it('sees nothing of another restaurant’s orders, even by asking for its id', async () => {
        const mine = await list(restaurants[1]!.token).expect(200);
        expect(ids(mine)).toEqual([...[idOf.tieAccepted!, idOf.tieReady!, idOf.tiePlaced!].sort(byId)]);

        const res = await list(restaurants[0]!.token, { restaurant_id: restaurantIds[1]! }).expect(200);
        expect(res.body).toEqual({ orders: [], next_cursor: null });
      });
    });

    describe('as a rider', () => {
      it('lists only the orders assigned to them', async () => {
        const res = await list(riders[0]!.token).expect(200);
        expect(ids(res).sort()).toEqual([idOf.delivered!, idOf.tieReady!].sort());

        const other = await list(riders[1]!.token).expect(200);
        expect(ids(other)).toEqual([idOf.otherSpare!]);
      });
    });

    describe('as an admin', () => {
      it('sees every customer’s orders', async () => {
        const res = await list(admin.token, { restaurant_id: restaurantIds[0]!, limit: 50 }).expect(200);
        expect(ids(res)).toEqual([idOf.cancelled!, idOf.otherPlaced!, idOf.placed!, idOf.delivered!]);
      });

      it('filters by restaurant and by rider', async () => {
        const byRider = await list(admin.token, { rider_id: riders[0]!.id }).expect(200);
        expect(ids(byRider).sort()).toEqual([idOf.delivered!, idOf.tieReady!].sort());
        const both = await list(admin.token, { rider_id: riders[1]!.id, restaurant_id: spareRestaurantId }).expect(200);
        expect(ids(both)).toEqual([idOf.otherSpare!]);
      });

      it('lists across the whole system newest first', async () => {
        const res = await list(admin.token, { limit: 50 }).expect(200);
        const stamps: string[] = res.body.orders.map((o: { created_at: string }) => o.created_at);
        expect(stamps).toEqual([...stamps].sort().reverse());
        expect(ids(res)).toEqual(expect.arrayContaining(ids(await list(admin.token, { restaurant_id: restaurantIds[0]! }).expect(200))));
      });
    });
  });

  describe('GET /api/orders/:id/events', () => {
    let orderId: string;

    beforeAll(async () => {
      // A real order through the API, so its first event is the real one, then the restaurant accepts it.
      const placed = await http
        .post('/api/orders')
        .set(auth(customers[0]!.token))
        .set('Idempotency-Key', randomUUID())
        .send({ restaurant_id: restaurantIds[0], items: [{ name: 'Naan', quantity: 1, price: 30 }] })
        .expect(201);
      orderId = placed.body.id;
      await prisma.order.update({ where: { id: orderId }, data: { paymentStatus: 'PAID' } });
      await http.post(`/api/orders/${orderId}/status`).set(auth(restaurants[0]!.token)).send({ status: 'ACCEPTED' }).expect(200);

      // What dispatch writes: an offer made by the system, and a rider taking it.
      await prisma.orderEvent.create({
        data: { orderId, type: 'OFFER_CREATED', payload: { offer_id: randomUUID(), rider_id: riders[0]!.id, distance_m: 840 } },
      });
      await prisma.orderEvent.create({
        data: { orderId, type: 'RIDER_ASSIGNED', actorId: riders[0]!.id, payload: { rider_id: riders[0]!.id } },
      });
      await prisma.order.update({ where: { id: orderId }, data: { riderId: riders[0]!.id } });
    });

    it('needs a sign-in', async () => {
      await events(undefined, orderId).expect(401);
    });

    it('shows the timeline, oldest first, with who acted', async () => {
      const res = await events(customers[0]!.token, orderId).expect(200);
      expect(res.body.events.map((e: { type: string }) => e.type)).toEqual(['ORDER_PLACED', 'STATUS_CHANGED', 'OFFER_CREATED', 'RIDER_ASSIGNED']);

      const [placed, accepted, offered, assigned] = res.body.events;
      expect(placed).toMatchObject({ from_status: null, to_status: 'PLACED', actor_role: 'CUSTOMER' });
      expect(accepted).toMatchObject({ from_status: 'PLACED', to_status: 'ACCEPTED', actor_role: 'RESTAURANT' });
      expect(offered).toMatchObject({ from_status: null, to_status: null, actor_role: null });
      expect(assigned).toMatchObject({ actor_role: 'RIDER' });

      const ascending = res.body.events.map((e: { id: number }) => e.id);
      expect(ascending).toEqual([...ascending].sort((a, b) => a - b));
      expect(placed.created_at).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    });

    it('is the same list for the customer, the restaurant, the assigned rider and an admin', async () => {
      const shapes = [];
      for (const actor of [customers[0]!, restaurants[0]!, riders[0]!, admin]) {
        const res = await events(actor.token, orderId).expect(200);
        shapes.push(res.body.events.map((e: { id: number; type: string; to_status: string | null; actor_role: string | null }) => [e.id, e.type, e.to_status, e.actor_role]));
      }
      expect(shapes[1]).toEqual(shapes[0]);
      expect(shapes[2]).toEqual(shapes[0]);
      expect(shapes[3]).toEqual(shapes[0]);
    });

    it('keeps the details from everyone but an admin, so nobody learns which riders were approached', async () => {
      for (const actor of [customers[0]!, restaurants[0]!, riders[0]!]) {
        const res = await events(actor.token, orderId).expect(200);
        expect(res.body.events.every((e: { payload: unknown }) => e.payload === null)).toBe(true);
        expect(JSON.stringify(res.body)).not.toContain(riders[0]!.id);
      }
    });

    it('gives an admin the details', async () => {
      const res = await events(admin.token, orderId).expect(200);
      const byType = Object.fromEntries(res.body.events.map((e: { type: string; payload: unknown }) => [e.type, e.payload]));
      expect(byType.OFFER_CREATED).toMatchObject({ rider_id: riders[0]!.id, distance_m: 840 });
      expect(byType.STATUS_CHANGED).toMatchObject({ acted_as: ['restaurant'] });
    });

    it('answers 404, not 403, to everyone else', async () => {
      // customers[1] did not place it, restaurants[1] does not own its restaurant, riders[1] was not assigned
      for (const actor of [customers[1]!, restaurants[1]!, riders[1]!]) {
        const res = await events(actor.token, orderId).expect(404);
        expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Order not found' });
      }
    });

    it('answers 404 for an order that does not exist, and for something that is not an id', async () => {
      await events(customers[0]!.token, randomUUID()).expect(404);
      await events(customers[0]!.token, 'not-a-uuid').expect(404);
    });

    it('is a route of its own: "events" on its own is just an id that matches no order', async () => {
      await http.get('/api/orders/events').set(auth(customers[0]!.token)).expect(404);
    });
  });
});
