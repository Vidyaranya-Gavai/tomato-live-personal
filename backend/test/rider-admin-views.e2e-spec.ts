import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { TokenService } from '../src/auth/token.service.js';
import { encodeCursor } from '../src/common/pagination/cursor.js';
import { PrismaService } from '../src/db/prisma.service.js';
import type { OrderStatus } from '../src/generated/prisma/enums.js';
import { LocationStore, riderKey } from '../src/location/location.store.js';
import { RedisService } from '../src/redis/redis.service.js';

// What the rider app and the ops dashboard read: a rider's own state, the admin list of riders, and the
// admin overview. On the real Postgres and Redis in .env (which must have EVAL_ENDPOINTS_ENABLED=true).
// Everything it creates is removed afterwards.
describe('rider state and admin views (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let store: LocationStore;
  let http: ReturnType<typeof request>;

  type Actor = { id: string; token: string };
  let riders: Actor[];
  let customer: Actor;
  let restaurant: Actor;
  let admin: Actor;
  let riderWithoutRow: Actor;
  const restaurantIds: string[] = [];
  const orderIds: string[] = [];

  const near = { lat: 18.5204, lng: 73.8567 };
  const auth = (actor: Actor) => ({ Authorization: `Bearer ${actor.token}` });
  const state = (actor: Actor | undefined, riderId: string) => {
    const req = http.get(`/api/riders/${riderId}/state`);
    return actor ? req.set(auth(actor)) : req;
  };
  const adminRiders = (actor: Actor | undefined, query: Record<string, string | number> = {}) => {
    const req = http.get('/api/admin/riders').query(query);
    return actor ? req.set(auth(actor)) : req;
  };
  const overview = (actor: Actor | undefined, query: Record<string, string> = {}) => {
    const req = http.get('/api/admin/overview').query(query);
    return actor ? req.set(auth(actor)) : req;
  };
  const ping = (actor: Actor, body: object) => http.post(`/api/riders/${actor.id}/location`).set(auth(actor)).send(body).expect(204);

  // Every rider in the database, page by page.
  async function everyRider(query: Record<string, string | number> = {}, limit = 2) {
    const all: { id: string; [key: string]: unknown }[] = [];
    const pageSizes: number[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 1000; pages++) {
      const res = await adminRiders(admin, { ...query, limit, ...(cursor && { cursor }) }).expect(200);
      all.push(...res.body.riders);
      pageSizes.push(res.body.riders.length);
      cursor = res.body.next_cursor ?? undefined;
      if (!cursor) return { all, pageSizes };
    }
    throw new Error('the list never ended');
  }

  const tokenFor = async (id: string, role: 'ADMIN' | 'RIDER') => (await app.get(TokenService, { strict: false }).issue({ id, role })).accessToken;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    store = app.get(LocationStore);
    http = request(app.getHttpServer());

    const actors = await http.post('/api/eval/actors').send({ riders: 3, restaurants: 1, customers: 1, near }).expect(201);
    ({ riders } = actors.body);
    customer = actors.body.customers[0];
    restaurant = actors.body.restaurants[0];
    restaurantIds.push(restaurant.id);

    const adminRow = await prisma.user.create({
      data: { role: 'ADMIN', name: 'E2E Admin', email: `e2e-views-${randomUUID()}@example.test`, passwordHash: '!' },
    });
    admin = { id: adminRow.id, token: await tokenFor(adminRow.id, 'ADMIN') };

    // A rider account whose riders row is missing (cannot happen through sign-up; the route must still answer 404).
    const orphan = await prisma.user.create({
      data: { role: 'RIDER', name: 'E2E Orphan', email: `e2e-views-${randomUUID()}@example.test`, passwordHash: '!' },
    });
    riderWithoutRow = { id: orphan.id, token: await tokenFor(orphan.id, 'RIDER') };
  });

  afterAll(async () => {
    const owners = await prisma.restaurant.findMany({ where: { id: { in: restaurantIds } }, select: { ownerUserId: true } });
    const riderIds = riders.map((r) => r.id);
    const users = [...riderIds, customer.id, admin.id, riderWithoutRow.id, ...owners.map((o) => o.ownerUserId)];
    await store.remove(riderIds);
    await prisma.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
    await prisma.rider.deleteMany({ where: { id: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  });

  describe('GET /api/riders/:id/state', () => {
    it('shows a freshly seeded rider: online, nothing carried, where they were put', async () => {
      const rider = riders[0]!;
      const res = await state(rider, rider.id).expect(200);
      const stored = await store.get(rider.id);

      expect(res.body).toMatchObject({ status: 'ONLINE', capacity: 2, active_load: 0, reserved: 0 });
      expect(res.body.last_location).toMatchObject({ lat: stored!.lat, lng: stored!.lng });
      expect(Math.abs(Date.now() - Date.parse(res.body.last_seen_at))).toBeLessThan(15_000);
    });

    it('follows the rider’s pings, with the optional fields only while they are sent', async () => {
      const rider = riders[0]!;
      await ping(rider, { lat: 18.53, lng: 73.86, heading: 270, speed: 5.5, accuracy: 12 });
      const withAll = await state(rider, rider.id).expect(200);
      expect(withAll.body.last_location).toEqual({ lat: 18.53, lng: 73.86, heading: 270, speed: 5.5, accuracy: 12 });

      await ping(rider, { lat: 18.54, lng: 73.87 });
      const bare = await state(rider, rider.id).expect(200);
      expect(bare.body.last_location).toEqual({ lat: 18.54, lng: 73.87, heading: null, speed: null, accuracy: null });
    });

    it('takes the counts and the status from the database', async () => {
      const rider = riders[1]!;
      await prisma.rider.update({ where: { id: rider.id }, data: { status: 'OFFLINE', activeLoad: 1, reserved: 1 } });
      const res = await state(rider, rider.id).expect(200);
      expect(res.body).toMatchObject({ status: 'OFFLINE', capacity: 2, active_load: 1, reserved: 1 });
      await prisma.rider.update({ where: { id: rider.id }, data: { status: 'ONLINE', activeLoad: 0, reserved: 0 } });
    });

    it('keeps the last position of a rider who has gone quiet, with the time it was received', async () => {
      const rider = riders[1]!;
      await ping(rider, { lat: 18.5, lng: 73.8 });
      const tenMinutesAgo = Date.now() - 10 * 60_000;
      await redis.hset(riderKey(rider.id), 'ts', String(tenMinutesAgo));

      const res = await state(rider, rider.id).expect(200);
      expect(res.body.last_location).toMatchObject({ lat: 18.5, lng: 73.8 });
      expect(res.body.last_seen_at).toBe(new Date(tenMinutesAgo).toISOString());
    });

    it('has no position and no last-seen time when none is stored, and still the database’s status', async () => {
      const rider = riders[2]!;
      await store.remove([rider.id]);
      const res = await state(rider, rider.id).expect(200);
      expect(res.body).toMatchObject({ status: 'ONLINE', last_location: null, last_seen_at: null });
    });

    it('is the same document each time: every field present, none missing', async () => {
      const res = await state(riders[2]!, riders[2]!.id).expect(200);
      expect(Object.keys(res.body).sort()).toEqual(['active_load', 'capacity', 'last_location', 'last_seen_at', 'reserved', 'status']);
    });

    it('needs a token', async () => {
      const res = await state(undefined, riders[0]!.id).expect(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    it('refuses a rider asking for another rider', async () => {
      const res = await state(riders[0]!, riders[1]!.id).expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it.each([
      ['a customer', () => customer],
      ['a restaurant', () => restaurant],
      ['an admin', () => admin],
    ])('refuses %s, even for a real rider’s id', async (_who, actor) => {
      const res = await state(actor(), riders[0]!.id).expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('is a 404 when the id is not an id', async () => {
      const res = await state(riders[0]!, 'not-a-uuid').expect(404);
      expect(res.body.error.message).toBe('Rider not found');
    });

    it('is a 404 for a rider account that has no riders row', async () => {
      const res = await state(riderWithoutRow, riderWithoutRow.id).expect(404);
      expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Rider not found' });
    });
  });

  describe('GET /api/admin/riders', () => {
    beforeAll(async () => {
      // Known starting point for this group: every test rider online, with a position.
      await prisma.rider.updateMany({ where: { id: { in: riders.map((r) => r.id) } }, data: { status: 'ONLINE', activeLoad: 0, reserved: 0 } });
      const spots = [18.5, 18.51, 18.52];
      for (const [i, rider] of riders.entries()) await ping(rider, { lat: spots[i]!, lng: 73.8 });
    });

    it('lists the riders with their name, state and position', async () => {
      const { all } = await everyRider({}, 50);
      const mine = riders.map((r) => all.find((row) => row.id === r.id));
      expect(mine.every(Boolean)).toBe(true);

      const [first, second] = mine;
      expect(first).toMatchObject({
        id: riders[0]!.id,
        name: expect.stringMatching(/^Eval Rider \d+$/),
        status: 'ONLINE',
        capacity: 2,
        active_load: 0,
        reserved: 0,
        last_location: { lat: 18.5, lng: 73.8, heading: null, speed: null, accuracy: null },
      });
      expect(Math.abs(Date.now() - Date.parse(first!.last_seen_at as string))).toBeLessThan(15_000);
      expect(second).toMatchObject({ last_location: { lat: 18.51, lng: 73.8 } });
    });

    it('gives a rider with no stored position nulls, and leaves the others’ positions alone', async () => {
      await store.remove([riders[2]!.id]);
      const { all } = await everyRider({}, 50);
      expect(all.find((r) => r.id === riders[2]!.id)).toMatchObject({ last_location: null, last_seen_at: null });
      expect(all.find((r) => r.id === riders[0]!.id)).toMatchObject({ last_location: { lat: 18.5 } });
      await ping(riders[2]!, { lat: 18.52, lng: 73.8 });
    });

    it('reports the database’s counts for each rider', async () => {
      await prisma.rider.update({ where: { id: riders[0]!.id }, data: { activeLoad: 2 } });
      const { all } = await everyRider({}, 50);
      expect(all.find((r) => r.id === riders[0]!.id)).toMatchObject({ active_load: 2, reserved: 0, capacity: 2 });
      expect(all.find((r) => r.id === riders[1]!.id)).toMatchObject({ active_load: 0 });
      await prisma.rider.update({ where: { id: riders[0]!.id }, data: { activeLoad: 0 } });
    });

    it('pages in id order: no rider twice, none skipped, each page no longer than asked', async () => {
      const { all, pageSizes } = await everyRider({}, 2);
      const ids = all.map((r) => r.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual([...ids].sort());
      expect(pageSizes.every((n) => n <= 2)).toBe(true);
      expect(pageSizes.slice(0, -1).every((n) => n === 2)).toBe(true);
      for (const rider of riders) expect(ids).toContain(rider.id);

      const inOnePage = await everyRider({}, 500);
      expect(inOnePage.all.map((r) => r.id)).toEqual(ids);
    });

    it('answers a page of 1 with a cursor that leads to the next rider', async () => {
      const first = await adminRiders(admin, { limit: 1 }).expect(200);
      expect(first.body.riders).toHaveLength(1);
      const second = await adminRiders(admin, { limit: 1, cursor: first.body.next_cursor }).expect(200);
      expect(second.body.riders[0].id > first.body.riders[0].id).toBe(true);
    });

    it('narrows to online or offline riders, and keeps the narrowing while paging', async () => {
      await prisma.rider.update({ where: { id: riders[2]!.id }, data: { status: 'OFFLINE' } });

      const offline = await everyRider({ status: 'OFFLINE' }, 1);
      expect(offline.all.every((r) => r.status === 'OFFLINE')).toBe(true);
      expect(offline.all.map((r) => r.id)).toContain(riders[2]!.id);

      const online = await everyRider({ status: 'ONLINE' }, 1);
      expect(online.all.every((r) => r.status === 'ONLINE')).toBe(true);
      expect(online.all.map((r) => r.id)).not.toContain(riders[2]!.id);
      expect(online.all.map((r) => r.id)).toEqual(expect.arrayContaining([riders[0]!.id, riders[1]!.id]));

      await prisma.rider.update({ where: { id: riders[2]!.id }, data: { status: 'ONLINE' } });
    });

    it('treats an empty status as no filter', async () => {
      const res = await adminRiders(admin, { status: '', limit: 500 }).expect(200);
      expect(res.body.riders.length).toBeGreaterThanOrEqual(3);
    });

    it('refuses what it cannot read, naming the field', async () => {
      const field = async (query: Record<string, string | number>) => (await adminRiders(admin, query).expect(400)).body.error.details.errors[0].field;
      expect(await field({ status: 'BUSY' })).toBe('status');
      expect(await field({ limit: 0 })).toBe('limit');
      expect(await field({ limit: 501 })).toBe('limit');
      expect(await field({ limit: 'lots' })).toBe('limit');
      expect(await field({ cursor: 'garbage' })).toBe('cursor');
      // another list’s cursor
      expect(await field({ cursor: encodeCursor({ t: '2027-01-01T00:00:00.000Z', id: riders[0]!.id }) })).toBe('cursor');
    });

    it('needs a token', async () => {
      const res = await adminRiders(undefined).expect(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    it.each([
      ['a customer', () => customer],
      ['a restaurant', () => restaurant],
      ['a rider', () => riders[0]!],
    ])('refuses %s', async (_who, actor) => {
      const res = await adminRiders(actor()).expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('GET /api/admin/overview', () => {
    // Orders on a day nothing else uses (5 March 2031 in India), with every time chosen, so each number is known.
    const DAY = '2031-03-05';
    const FROM = '2031-03-04T18:30:00.000Z'; // midnight in Kolkata
    const TO = '2031-03-05T18:30:00.000Z';
    const B = Date.parse('2031-03-05T04:00:00.000Z');
    const minutes = (n: number) => new Date(B + n * 60_000);

    async function order(o: {
      status: OrderStatus;
      created: Date;
      accepted?: number | Date;
      ready?: number | Date;
      picked?: number | Date;
      delivered?: number | Date;
      assigned?: (number | Date)[]; // the RIDER_ASSIGNED events
    }) {
      const when = (v: number | Date | undefined) => (v === undefined ? null : v instanceof Date ? v : minutes(v));
      const row = await prisma.order.create({
        data: {
          customerId: customer.id,
          restaurantId: restaurant.id,
          status: o.status,
          items: [{ name: 'Naan', quantity: 1, price: 30 }],
          total: 30,
          pickupLat: 18.5,
          pickupLng: 73.8,
          dropoffLat: 18.51,
          dropoffLng: 73.81,
          createdAt: o.created,
          acceptedAt: when(o.accepted),
          readyAt: when(o.ready),
          pickedUpAt: when(o.picked),
          deliveredAt: when(o.delivered),
        },
      });
      orderIds.push(row.id);
      for (const at of o.assigned ?? []) {
        await prisma.orderEvent.create({ data: { orderId: row.id, type: 'RIDER_ASSIGNED', createdAt: when(at)! } });
      }
      return row.id;
    }

    beforeAll(async () => {
      // Inside the day. Placed to accepted: 2, 4, 6, 1 and 1 minutes (the READY and the CANCELLED order were accepted too).
      await order({ status: 'DELIVERED', created: minutes(0), accepted: 2, ready: 10, picked: 20, delivered: 35, assigned: [10.5, 11] }); // assigned 1 min after ready (the last event counts)
      await order({ status: 'DELIVERED', created: minutes(60), accepted: 64, ready: 74, picked: 84, delivered: 90, assigned: [77] }); // 3 min; picked to delivered 6
      await order({ status: 'PLACED', created: minutes(120) });
      await order({ status: 'ACCEPTED', created: minutes(180), accepted: 186 });
      await order({ status: 'READY', created: minutes(240), accepted: 241, ready: 250 }); // ready, no rider yet
      await order({ status: 'CANCELLED', created: minutes(300), accepted: 301 });
      // The edges of the day in Kolkata: the first and last millisecond are in, the next ones out.
      await order({ status: 'PLACED', created: new Date(FROM) });
      await order({ status: 'PLACED', created: new Date(Date.parse(TO) - 1) });
      // Outside: a day before and a day after, each with a very long wait that would move every average if counted.
      const before = new Date(Date.parse(FROM) - 1);
      const after = new Date(TO);
      await order({ status: 'DELIVERED', created: before, accepted: new Date(before.getTime() + 100 * 60_000), ready: new Date(before.getTime() + 200 * 60_000), picked: new Date(before.getTime() + 300 * 60_000), delivered: new Date(before.getTime() + 400 * 60_000), assigned: [new Date(before.getTime() + 260 * 60_000)] });
      await order({ status: 'DELIVERED', created: after, accepted: new Date(after.getTime() + 100 * 60_000), ready: new Date(after.getTime() + 200 * 60_000), picked: new Date(after.getTime() + 300 * 60_000), delivered: new Date(after.getTime() + 400 * 60_000), assigned: [new Date(after.getTime() + 260 * 60_000)] });
    });

    it('counts the orders of the day by status, with every status present', async () => {
      const res = await overview(admin, { date: DAY }).expect(200);
      expect(res.body.orders_by_status).toEqual({ PLACED: 3, ACCEPTED: 1, READY: 1, PICKED_UP: 0, DELIVERED: 2, CANCELLED: 1 });
      expect(res.body.orders_total).toBe(8);
    });

    it('says which day it reported, in which zone, and where that day starts and ends', async () => {
      const res = await overview(admin, { date: DAY }).expect(200);
      expect(res.body).toMatchObject({ date: DAY, tz: 'Asia/Kolkata', from: FROM, to: TO });
    });

    it('averages the three stretches, each over the orders that reached both ends', async () => {
      const res = await overview(admin, { date: DAY }).expect(200);
      expect(res.body.avg_minutes).toEqual({
        // (2 + 4 + 6 + 1 + 1) / 5: the PLACED orders have no accepted_at, so they are not in it
        placed_to_accepted: { minutes: 2.8, samples: 5 },
        ready_to_assigned: { minutes: 2, samples: 2 },
        picked_to_delivered: { minutes: 10.5, samples: 2 },
      });
    });

    it('measures the hand-over to the rider from the last assignment event', async () => {
      // the first order has events at 10.5 and 11 minutes, ready at 10: the last one counts (1 minute), not the first (0.5)
      const res = await overview(admin, { date: DAY }).expect(200);
      expect(res.body.avg_minutes.ready_to_assigned.minutes).toBe(2);
    });

    it('starts and ends the day where the time zone says', async () => {
      const utc = await overview(admin, { date: DAY, tz: 'UTC' }).expect(200);
      expect(utc.body).toMatchObject({ date: DAY, tz: 'UTC', from: '2031-03-05T00:00:00.000Z', to: '2031-03-06T00:00:00.000Z' });
      // In UTC the order placed at the first instant of the Kolkata day (Mar 4, 18:30) is yesterday's, and the
      // delivered one at the end of it (Mar 5, 18:30) is today's.
      expect(utc.body.orders_by_status).toMatchObject({ PLACED: 2, DELIVERED: 3 });
    });

    it('knows that a day can be 23 hours long (daylight saving)', async () => {
      const res = await overview(admin, { date: '2031-03-09', tz: 'America/New_York' }).expect(200);
      expect(res.body.from).toBe('2031-03-09T05:00:00.000Z');
      expect(res.body.to).toBe('2031-03-10T04:00:00.000Z');
    });

    it('reports today in Kolkata by default', async () => {
      const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      const before = today();
      const res = await overview(admin).expect(200);
      const after = today();

      expect([before, after]).toContain(res.body.date);
      expect(res.body.tz).toBe('Asia/Kolkata');
      expect(Date.parse(res.body.to) - Date.parse(res.body.from)).toBe(24 * 3600_000);
      expect(Date.parse(res.body.from)).toBeLessThanOrEqual(Date.now());
      expect(Date.parse(res.body.to)).toBeGreaterThan(Date.now());
    });

    it('is all zeros, with no averages, on a day with no orders', async () => {
      const res = await overview(admin, { date: '2031-06-01' }).expect(200);
      expect(res.body.orders_total).toBe(0);
      expect(res.body.orders_by_status).toEqual({ PLACED: 0, ACCEPTED: 0, READY: 0, PICKED_UP: 0, DELIVERED: 0, CANCELLED: 0 });
      expect(res.body.avg_minutes).toEqual({
        placed_to_accepted: { minutes: null, samples: 0 },
        ready_to_assigned: { minutes: null, samples: 0 },
        picked_to_delivered: { minutes: null, samples: 0 },
      });
    });

    it('counts the riders who are online now, whatever day was asked for', async () => {
      const online = async (query: Record<string, string> = {}) => (await overview(admin, query).expect(200)).body.online_riders as number;
      const expected = await prisma.rider.count({ where: { status: 'ONLINE' } });
      expect(await online()).toBe(expected);
      expect(await online({ date: DAY })).toBe(expected);

      await prisma.rider.update({ where: { id: riders[0]!.id }, data: { status: 'OFFLINE' } });
      expect(await online()).toBe(expected - 1);
      await prisma.rider.update({ where: { id: riders[0]!.id }, data: { status: 'ONLINE' } });
      expect(await online()).toBe(expected);
    });

    it('treats empty values as not given', async () => {
      const res = await overview(admin, { date: '', tz: '' }).expect(200);
      expect(res.body.tz).toBe('Asia/Kolkata');
    });

    it('refuses a date or zone it cannot use, naming the field', async () => {
      const field = async (query: Record<string, string>) => (await overview(admin, query).expect(400)).body.error.details.errors[0].field;
      expect(await field({ date: '2031-02-30' })).toBe('date');
      expect(await field({ date: '5-3-2031' })).toBe('date');
      expect(await field({ tz: 'Mars/Phobos' })).toBe('tz');
      // PostgreSQL would read this as five and a half hours WEST of Greenwich, so it must not get that far
      expect(await field({ tz: '+05:30' })).toBe('tz');
    });

    it('needs a token', async () => {
      const res = await overview(undefined).expect(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    it.each([
      ['a customer', () => customer],
      ['a restaurant', () => restaurant],
      ['a rider', () => riders[0]!],
    ])('refuses %s', async (_who, actor) => {
      const res = await overview(actor()).expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });
});
