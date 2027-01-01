import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { PrismaService } from '../src/db/prisma.service.js';

// Runs against the real Postgres and Redis in .env, which must have EVAL_ENDPOINTS_ENABLED=true.
// Everything it creates is removed afterwards (menu items go with their restaurant).
describe('restaurants and menus (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;

  let customers: { id: string; token: string }[];
  let owners: { id: string; token: string }[];

  // Every restaurant of this run has a name with this tag, and sits near a point far from anywhere
  // a developer would seed real data, so "nearest first" can be checked against exact distances.
  const tag = `zz${randomUUID().slice(0, 8)}`;
  const HERE = { lat: 10, lng: 20 };
  // 0.001 degrees of latitude is about 111 m.
  const at = (metresNorth: number) => ({ lat: HERE.lat + metresNorth / 111_195, lng: HERE.lng });

  // name, distance from HERE in metres, and what the menu holds
  const layout = [
    { key: 'A', name: 'echo', north: 111, menu: 'open' },
    { key: 'B', name: 'alpha', north: 222, menu: 'open' },
    { key: 'C', name: 'delta', north: 333, menu: 'open' },
    { key: 'D', name: 'bravo', north: 333, menu: 'open' }, // exactly as far as C
    { key: 'E', name: 'charlie', north: 444, menu: 'open' },
    { key: 'CLOSED', name: 'foxtrot', north: 555, menu: 'open', closed: true },
    { key: 'SOLDOUT', name: 'golf', north: 666, menu: 'sold-out' },
    { key: 'EMPTY', name: 'hotel', north: 777, menu: 'empty' },
    { key: 'TOGGLE', name: 'india', north: 888, menu: 'open' },
    { key: 'CRUD', name: 'juliet', north: 999, menu: 'empty' },
    { key: 'CAP', name: 'kilo', north: 1110, menu: 'empty' },
  ] as const;
  type Key = (typeof layout)[number]['key'];
  const R = {} as Record<Key, { id: string; token: string; ownerId: string }>;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const addItem = (key: Key, body: object) => http.post(`/api/restaurants/${R[key].id}/menu-items`).set(auth(R[key].token)).send(body);

  type Listed = { id: string; distance_m: number | null };
  type Page = { restaurants: Listed[]; next_cursor: string | null };
  // Reads the whole public list, following next_cursor, and keeps only this run's restaurants in the order they came.
  const listAll = async (query: Record<string, string | number> = {}) => {
    const mine = new Set(Object.values(R).map((r) => r.id));
    const found: Listed[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Page = (await http.get('/api/restaurants').query({ limit: 50, ...query, ...(cursor ? { cursor } : {}) }).expect(200)).body;
      found.push(...page.restaurants.filter((row) => mine.has(row.id)));
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor && pages < 200);
    return found;
  };
  const here = { near_lat: HERE.lat, near_lng: HERE.lng };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    http = request(app.getHttpServer());

    const actors = await http.post('/api/eval/actors').send({ restaurants: layout.length, customers: 2, near: HERE }).expect(201);
    customers = actors.body.customers;
    const made = actors.body.restaurants as { id: string; token: string }[];

    for (const [index, spec] of layout.entries()) {
      const restaurant = made[index]!;
      const row = await prisma.restaurant.update({
        where: { id: restaurant.id },
        data: { name: `${tag}-${spec.name}`, ...at(spec.north), isOpen: !('closed' in spec) },
        select: { ownerUserId: true },
      });
      R[spec.key] = { ...restaurant, ownerId: row.ownerUserId };
    }
    owners = layout.map((spec) => ({ id: R[spec.key].ownerId, token: R[spec.key].token }));

    // Menus are made through the API, so the create route is what fills every later test.
    for (const spec of layout) {
      if (spec.menu === 'open') {
        await addItem(spec.key, { name: 'Naan', price: 30 }).expect(201);
        await addItem(spec.key, { name: 'Paneer Tikka', description: 'Charcoal grilled', price: 250.5 }).expect(201);
      } else if (spec.menu === 'sold-out') {
        await addItem(spec.key, { name: 'Dal', price: 90, is_available: false }).expect(201);
      }
    }
  });

  afterAll(async () => {
    const restaurantIds = Object.values(R).map((r) => r.id);
    const userIds = [...(customers ?? []).map((c) => c.id), ...(owners ?? []).map((o) => o.id)];
    await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  describe('GET /api/restaurants', () => {
    it('is public', async () => {
      const res = await http.get('/api/restaurants').expect(200);
      expect(Array.isArray(res.body.restaurants)).toBe(true);
      expect(res.body).toHaveProperty('next_cursor');
    });

    it('lists open restaurants that have something to order, nearest first, with the distance', async () => {
      const listed = await listAll(here);
      const ids = listed.map((row) => row.id);

      // C and D are exactly as far as each other: the tie is broken by id, the same way every time.
      const tie = [R.C.id, R.D.id].sort();
      expect(ids).toEqual([R.A.id, R.B.id, ...tie, R.E.id, R.TOGGLE.id, R.CRUD.id].filter((id) => ids.includes(id)));
      expect(ids).toEqual(expect.arrayContaining([R.A.id, R.B.id, R.C.id, R.D.id, R.E.id, R.TOGGLE.id]));

      expect(listed.find((row) => row.id === R.A.id)!.distance_m).toBeGreaterThanOrEqual(109);
      expect(listed.find((row) => row.id === R.A.id)!.distance_m).toBeLessThanOrEqual(113);
      expect(listed.find((row) => row.id === R.E.id)!.distance_m).toBeGreaterThanOrEqual(442);
      expect(listed.find((row) => row.id === R.E.id)!.distance_m).toBeLessThanOrEqual(446);
    });

    it('leaves out a closed restaurant, one whose items are all sold out, and one with no items', async () => {
      const ids = (await listAll(here)).map((row) => row.id);
      expect(ids).not.toContain(R.CLOSED.id);
      expect(ids).not.toContain(R.SOLDOUT.id);
      expect(ids).not.toContain(R.EMPTY.id);
    });

    it('puts them in name order, without a distance, when no position is given', async () => {
      const listed = await listAll();
      const byName = [R.B, R.D, R.E, R.C, R.A]; // alpha, bravo, charlie, delta, echo
      expect(listed.map((row) => row.id).filter((id) => byName.some((r) => r.id === id))).toEqual(byName.map((r) => r.id));
      expect(listed.every((row) => row.distance_m === null)).toBe(true);
    });

    it('treats an empty position as no position', async () => {
      const res = await http.get('/api/restaurants?near_lat=&near_lng=&limit=1').expect(200);
      expect(res.body.restaurants[0].distance_m).toBeNull();
    });

    it('returns each restaurant as the documented shape', async () => {
      const [row] = (await http.get('/api/restaurants').query({ ...here, limit: 1 }).expect(200)).body.restaurants;
      expect(Object.keys(row).sort()).toEqual(['avg_prep_min', 'distance_m', 'id', 'is_open', 'lat', 'lng', 'name']);
    });

    describe('pages', () => {
      it('stops at the limit and hands back a cursor', async () => {
        const res = await http.get('/api/restaurants').query({ ...here, limit: 2 }).expect(200);
        expect(res.body.restaurants.map((row: Listed) => row.id)).toEqual([R.A.id, R.B.id]);
        expect(res.body.next_cursor).toEqual(expect.any(String));
      });

      it('carries on from the cursor, even through a tie that straddles two pages', async () => {
        // With three to a page, the first of the tied pair ends page one and the second starts page two.
        const tie = [R.C.id, R.D.id].sort();
        const first = await http.get('/api/restaurants').query({ ...here, limit: 3 }).expect(200);
        expect(first.body.restaurants.map((row: Listed) => row.id)).toEqual([R.A.id, R.B.id, tie[0]]);

        const second = await http.get('/api/restaurants').query({ ...here, limit: 3, cursor: first.body.next_cursor }).expect(200);
        expect(second.body.restaurants.slice(0, 2).map((row: Listed) => row.id)).toEqual([tie[1], R.E.id]);
      });

      it('never repeats or skips a restaurant across pages of one', async () => {
        const whole = await http.get('/api/restaurants').query({ ...here, limit: 50 }).expect(200);
        const expected = (whole.body.restaurants as Listed[]).map((row) => row.id);

        const walked: string[] = [];
        let cursor: string | null = null;
        do {
          const page: Page = (await http.get('/api/restaurants').query({ ...here, limit: 1, ...(cursor ? { cursor } : {}) }).expect(200)).body;
          walked.push(...page.restaurants.map((row) => row.id));
          cursor = page.next_cursor;
        } while (cursor && walked.length < expected.length + 5);

        expect(walked).toEqual(expected);
      });

      it('has no cursor on the last page', async () => {
        const res = await http.get('/api/restaurants').query({ ...here, limit: 50 }).expect(200);
        // Unless the database holds more than 50 restaurants with menus, everything fits.
        if (res.body.restaurants.length < 50) expect(res.body.next_cursor).toBeNull();
      });

      it('pages by name too', async () => {
        const all = (await http.get('/api/restaurants').query({ limit: 50 }).expect(200)).body.restaurants as Listed[];
        const firstTwo = await http.get('/api/restaurants').query({ limit: 2 }).expect(200);
        expect(firstTwo.body.restaurants.map((row: Listed) => row.id)).toEqual(all.slice(0, 2).map((row) => row.id));
        if (all.length > 2) {
          const next = await http.get('/api/restaurants').query({ limit: 2, cursor: firstTwo.body.next_cursor }).expect(200);
          expect(next.body.restaurants.map((row: Listed) => row.id)).toEqual(all.slice(2, 4).map((row) => row.id));
        }
      });
    });

    describe('refuses', () => {
      const fieldOf = (res: { body: { error: { details: { errors: { field: string }[] } } } }) => res.body.error.details.errors.map((e) => e.field);

      it.each([
        ['only a latitude', '?near_lat=10', 'near_lat'],
        ['only a longitude', '?near_lng=20', 'near_lat'],
        ['a latitude of 91', '?near_lat=91&near_lng=0', 'near_lat'],
        ['a longitude of 181', '?near_lat=0&near_lng=181', 'near_lng'],
        ['a latitude that is not a number', '?near_lat=north&near_lng=0', 'near_lat'],
        ['a limit of 0', '?limit=0', 'limit'],
        ['a limit of 51', '?limit=51', 'limit'],
        ['a limit of 2.5', '?limit=2.5', 'limit'],
      ])('%s', async (_name, query, field) => {
        const res = await http.get(`/api/restaurants${query}`).expect(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(fieldOf(res)).toContain(field);
      });

      it('a cursor that is not one', async () => {
        const res = await http.get('/api/restaurants?cursor=not-a-cursor').expect(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(fieldOf(res)).toEqual(['cursor']);
      });

      it('a cursor with the wrong contents', async () => {
        const forged = Buffer.from(JSON.stringify({ k: 'x; DROP TABLE restaurants', id: 'nope' })).toString('base64url');
        const res = await http.get('/api/restaurants').query({ cursor: forged }).expect(400);
        expect(fieldOf(res)).toEqual(['cursor']);
      });

      it('a cursor from a distance list used on a name list, and the other way round', async () => {
        const byDistance = (await http.get('/api/restaurants').query({ ...here, limit: 1 }).expect(200)).body.next_cursor;
        const byName = (await http.get('/api/restaurants').query({ limit: 1 }).expect(200)).body.next_cursor;
        await http.get('/api/restaurants').query({ limit: 1, cursor: byDistance }).expect(400);
        await http.get('/api/restaurants').query({ ...here, limit: 1, cursor: byName }).expect(400);
      });
    });
  });

  describe('GET /api/restaurants/:id', () => {
    it('is public and returns the restaurant with its available items in menu order', async () => {
      const res = await http.get(`/api/restaurants/${R.A.id}`).expect(200);
      expect(res.body).toMatchObject({ id: R.A.id, name: `${tag}-echo`, is_open: true });
      expect(res.body.menu.map((item: { name: string }) => item.name)).toEqual(['Naan', 'Paneer Tikka']);
      expect(res.body.menu[1]).toEqual({
        id: expect.any(String),
        restaurant_id: R.A.id,
        name: 'Paneer Tikka',
        description: 'Charcoal grilled',
        price: 250.5,
        is_available: true,
        sort_order: 2,
      });
    });

    it('hides items that are not available', async () => {
      const res = await http.get(`/api/restaurants/${R.SOLDOUT.id}`).expect(200);
      expect(res.body.menu).toEqual([]);
    });

    it('still shows a closed restaurant, as closed, with its menu', async () => {
      const res = await http.get(`/api/restaurants/${R.CLOSED.id}`).expect(200);
      expect(res.body).toMatchObject({ id: R.CLOSED.id, is_open: false });
      expect(res.body.menu).toHaveLength(2);
    });

    it.each([
      ['an id nobody has', randomUUID()],
      ['something that is not an id', 'not-a-uuid'],
    ])('answers 404 for %s', async (_name, id) => {
      const res = await http.get(`/api/restaurants/${id}`).expect(404);
      expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Restaurant not found' });
    });
  });

  describe('GET /api/restaurants/mine', () => {
    it('needs a sign-in, and a restaurant account', async () => {
      await http.get('/api/restaurants/mine').expect(401);
      const res = await http.get('/api/restaurants/mine').set(auth(customers[0]!.token)).expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('returns the owner’s restaurant with every item, sold out ones too', async () => {
      const res = await http.get('/api/restaurants/mine').set(auth(R.SOLDOUT.token)).expect(200);
      expect(res.body.restaurants).toHaveLength(1);
      expect(res.body.restaurants[0]).toMatchObject({ id: R.SOLDOUT.id, is_open: true });
      expect(res.body.restaurants[0].menu).toEqual([expect.objectContaining({ name: 'Dal', price: 90, is_available: false })]);
    });

    it('shows a closed restaurant and an empty menu', async () => {
      const closed = await http.get('/api/restaurants/mine').set(auth(R.CLOSED.token)).expect(200);
      expect(closed.body.restaurants[0]).toMatchObject({ id: R.CLOSED.id, is_open: false });
      const empty = await http.get('/api/restaurants/mine').set(auth(R.EMPTY.token)).expect(200);
      expect(empty.body.restaurants[0].menu).toEqual([]);
    });

    it('never includes somebody else’s restaurant', async () => {
      const res = await http.get('/api/restaurants/mine').set(auth(R.A.token)).expect(200);
      expect(res.body.restaurants.map((r: { id: string }) => r.id)).toEqual([R.A.id]);
    });

    it('is not mistaken for a restaurant id', async () => {
      // "mine" would be a 404 here if it were read as :id
      await http.get('/api/restaurants/mine').set(auth(R.A.token)).expect(200);
    });
  });

  describe('PATCH /api/restaurants/:id', () => {
    const patch = (key: Key, body: object, token = R[key].token) => http.patch(`/api/restaurants/${R[key].id}`).set(auth(token)).send(body);

    it('lets the owner rename it, and change the prep time', async () => {
      const res = await patch('B', { name: `  ${tag}-alpha  `, avg_prep_min: 35 }).expect(200);
      expect(res.body).toEqual({ id: R.B.id, name: `${tag}-alpha`, lat: expect.any(Number), lng: expect.any(Number), avg_prep_min: 35, is_open: true });
      expect((await prisma.restaurant.findUniqueOrThrow({ where: { id: R.B.id } })).avgPrepMin).toBe(35);
    });

    it('closes and reopens a restaurant, which leaves and rejoins the public list', async () => {
      const listed = async () => (await listAll(here)).map((row) => row.id).includes(R.TOGGLE.id);
      expect(await listed()).toBe(true);

      const closed = await patch('TOGGLE', { is_open: false }).expect(200);
      expect(closed.body.is_open).toBe(false);
      expect(await listed()).toBe(false);
      // Its page is still there, saying so.
      expect((await http.get(`/api/restaurants/${R.TOGGLE.id}`).expect(200)).body.is_open).toBe(false);

      await patch('TOGGLE', { is_open: true }).expect(200);
      expect(await listed()).toBe(true);
    });

    it('answers 404 to another restaurant’s owner, and changes nothing', async () => {
      const res = await patch('A', { name: 'hijacked' }, R.B.token).expect(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect((await prisma.restaurant.findUniqueOrThrow({ where: { id: R.A.id } })).name).toBe(`${tag}-echo`);
    });

    it('answers 404 for a restaurant that does not exist, and for something that is not an id', async () => {
      await http.patch(`/api/restaurants/${randomUUID()}`).set(auth(R.A.token)).send({ is_open: true }).expect(404);
      await http.patch('/api/restaurants/nope').set(auth(R.A.token)).send({ is_open: true }).expect(404);
    });

    it('is for restaurant accounts only', async () => {
      await http.patch(`/api/restaurants/${R.A.id}`).send({ is_open: false }).expect(401);
      await patch('A', { is_open: false }, customers[0]!.token).expect(403);
    });

    it.each([
      ['an empty body', {}],
      ['a prep time of 0', { avg_prep_min: 0 }],
      ['a blank name', { name: '  ' }],
      ['is_open as text', { is_open: 'no' }],
    ])('refuses %s', async (_name, body) => {
      const res = await patch('A', body).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('cannot move the restaurant or hand it to someone else', async () => {
      const before = await prisma.restaurant.findUniqueOrThrow({ where: { id: R.A.id } });
      await patch('A', { is_open: true, lat: 1, lng: 1, owner_user_id: customers[0]!.id }).expect(200);
      const after = await prisma.restaurant.findUniqueOrThrow({ where: { id: R.A.id } });
      expect([after.lat, after.lng, after.ownerUserId]).toEqual([before.lat, before.lng, before.ownerUserId]);
    });
  });

  describe('menu items', () => {
    const itemsOf = (key: Key) => prisma.menuItem.findMany({ where: { restaurantId: R[key].id }, orderBy: { sortOrder: 'asc' } });

    describe('POST /api/restaurants/:id/menu-items', () => {
      it('creates an item with the defaults filled in, and puts it at the end of the menu', async () => {
        const first = await addItem('CRUD', { name: '  Samosa ', price: 20 }).expect(201);
        expect(first.body).toEqual({
          id: expect.any(String),
          restaurant_id: R.CRUD.id,
          name: 'Samosa',
          description: '',
          price: 20,
          is_available: true,
          sort_order: 1,
        });
        const second = await addItem('CRUD', { name: 'Chai', price: 12.5, description: 'Masala', is_available: false }).expect(201);
        expect(second.body).toMatchObject({ name: 'Chai', price: 12.5, description: 'Masala', is_available: false, sort_order: 2 });
      });

      it('keeps the price to the paisa in the database', async () => {
        const res = await addItem('CRUD', { name: 'Lassi', price: 1.15 }).expect(201);
        expect(res.body.price).toBe(1.15);
        const row = await prisma.menuItem.findUniqueOrThrow({ where: { id: res.body.id } });
        expect(row.price.toString()).toBe('1.15');
      });

      it('takes an explicit position, and later items still go after the last one', async () => {
        const res = await addItem('CRUD', { name: 'Welcome drink', price: 0, sort_order: 0 }).expect(201);
        expect(res.body).toMatchObject({ price: 0, sort_order: 0 });
        const next = await addItem('CRUD', { name: 'Dessert', price: 60 }).expect(201);
        const max = Math.max(...(await itemsOf('CRUD')).map((row) => row.sortOrder));
        expect(next.body.sort_order).toBe(max);
      });

      it('gives simultaneous items different positions', async () => {
        const before = (await itemsOf('CRUD')).length;
        const results = await Promise.all(Array.from({ length: 5 }, (_, i) => addItem('CRUD', { name: `Rush ${i}`, price: 10 })));
        expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
        const orders = results.map((r) => r.body.sort_order);
        expect(new Set(orders).size).toBe(5);
        expect((await itemsOf('CRUD')).length).toBe(before + 5);
      });

      it.each([
        ['a price with three decimals', { name: 'Tea', price: 19.999 }, 'price'],
        ['a negative price', { name: 'Tea', price: -1 }, 'price'],
        ['a price given as text', { name: 'Tea', price: '10' }, 'price'],
        ['no price', { name: 'Tea' }, 'price'],
        ['a blank name', { name: '   ', price: 10 }, 'name'],
        ['no name', { price: 10 }, 'name'],
      ])('refuses %s', async (_name, body, field) => {
        const before = (await itemsOf('CRUD')).length;
        const res = await addItem('CRUD', body).expect(400);
        expect(res.body.error.details.errors.map((e: { field: string }) => e.field)).toContain(field);
        expect((await itemsOf('CRUD')).length).toBe(before);
      });

      it('answers 404 to the owner of another restaurant, and adds nothing', async () => {
        const before = (await itemsOf('CRUD')).length;
        await http.post(`/api/restaurants/${R.CRUD.id}/menu-items`).set(auth(R.A.token)).send({ name: 'Sneaky', price: 1 }).expect(404);
        expect((await itemsOf('CRUD')).length).toBe(before);
      });

      it('answers 404 for a restaurant that does not exist', async () => {
        await http.post(`/api/restaurants/${randomUUID()}/menu-items`).set(auth(R.A.token)).send({ name: 'Ghost', price: 1 }).expect(404);
      });

      it('is for restaurant accounts only', async () => {
        await http.post(`/api/restaurants/${R.CRUD.id}/menu-items`).send({ name: 'Tea', price: 1 }).expect(401);
        await http.post(`/api/restaurants/${R.CRUD.id}/menu-items`).set(auth(customers[0]!.token)).send({ name: 'Tea', price: 1 }).expect(403);
      });
    });

    describe('PATCH /api/restaurants/:id/menu-items/:itemId', () => {
      const patchItem = (key: Key, itemId: string, body: object, token = R[key].token) =>
        http.patch(`/api/restaurants/${R[key].id}/menu-items/${itemId}`).set(auth(token)).send(body);
      let itemId: string;

      beforeAll(async () => {
        itemId = (await addItem('CRUD', { name: 'Biryani', description: 'Hyderabadi', price: 300 }).expect(201)).body.id;
      });

      it('changes only the fields sent', async () => {
        const res = await patchItem('CRUD', itemId, { price: 320.25, is_available: false }).expect(200);
        expect(res.body).toMatchObject({ id: itemId, name: 'Biryani', description: 'Hyderabadi', price: 320.25, is_available: false });
        const row = await prisma.menuItem.findUniqueOrThrow({ where: { id: itemId } });
        expect([row.price.toString(), row.isAvailable, row.name]).toEqual(['320.25', false, 'Biryani']);
      });

      it('can put it back on sale and rename it', async () => {
        const res = await patchItem('CRUD', itemId, { name: 'Chicken Biryani', is_available: true, sort_order: 50 }).expect(200);
        expect(res.body).toMatchObject({ name: 'Chicken Biryani', is_available: true, sort_order: 50, price: 320.25 });
      });

      it.each([
        ['an empty body', {}],
        ['a price with three decimals', { price: 1.005 }],
        ['a negative price', { price: -1 }],
      ])('refuses %s', async (_name, body) => {
        await patchItem('CRUD', itemId, body).expect(400);
      });

      it('answers 404 to another restaurant’s owner, and changes nothing', async () => {
        await patchItem('CRUD', itemId, { price: 1 }, R.A.token).expect(404);
        expect(Number((await prisma.menuItem.findUniqueOrThrow({ where: { id: itemId } })).price)).toBe(320.25);
      });

      it('answers 404 for an item that belongs to a different restaurant', async () => {
        const other = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: R.A.id } });
        await patchItem('CRUD', other.id, { price: 1 }).expect(404);
        expect(Number((await prisma.menuItem.findUniqueOrThrow({ where: { id: other.id } })).price)).toBe(Number(other.price));
      });

      it('answers 404 for an item that does not exist or is not an id', async () => {
        const res = await patchItem('CRUD', randomUUID(), { price: 1 }).expect(404);
        expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Menu item not found' });
        await patchItem('CRUD', 'nope', { price: 1 }).expect(404);
      });

      it('is for restaurant accounts only', async () => {
        await http.patch(`/api/restaurants/${R.CRUD.id}/menu-items/${itemId}`).send({ price: 1 }).expect(401);
        await patchItem('CRUD', itemId, { price: 1 }, customers[0]!.token).expect(403);
      });
    });

    describe('DELETE /api/restaurants/:id/menu-items/:itemId', () => {
      const del = (key: Key, itemId: string, token = R[key].token) =>
        http.delete(`/api/restaurants/${R[key].id}/menu-items/${itemId}`).set(auth(token));

      it('removes the item and answers 204 with no body', async () => {
        const made = (await addItem('CRUD', { name: 'Doomed', price: 5 }).expect(201)).body.id;
        const res = await del('CRUD', made).expect(204);
        expect(res.text).toBe('');
        expect(await prisma.menuItem.findUnique({ where: { id: made } })).toBeNull();
        const mine = await http.get('/api/restaurants/mine').set(auth(R.CRUD.token)).expect(200);
        expect(mine.body.restaurants[0].menu.map((i: { id: string }) => i.id)).not.toContain(made);
      });

      it('answers 404 the second time', async () => {
        const made = (await addItem('CRUD', { name: 'Twice', price: 5 }).expect(201)).body.id;
        await del('CRUD', made).expect(204);
        await del('CRUD', made).expect(404);
      });

      it('answers 404 to another restaurant’s owner, and keeps the item', async () => {
        const made = (await addItem('CRUD', { name: 'Kept', price: 5 }).expect(201)).body.id;
        await del('CRUD', made, R.A.token).expect(404);
        expect(await prisma.menuItem.findUnique({ where: { id: made } })).not.toBeNull();
      });

      it('answers 404 for an item of a different restaurant', async () => {
        const other = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: R.A.id } });
        await del('CRUD', other.id).expect(404);
        expect(await prisma.menuItem.findUnique({ where: { id: other.id } })).not.toBeNull();
      });

      it('is for restaurant accounts only', async () => {
        const made = (await addItem('CRUD', { name: 'Guarded', price: 5 }).expect(201)).body.id;
        await http.delete(`/api/restaurants/${R.CRUD.id}/menu-items/${made}`).expect(401);
        await del('CRUD', made, customers[0]!.token).expect(403);
        expect(await prisma.menuItem.findUnique({ where: { id: made } })).not.toBeNull();
      });
    });

    describe('the size of a menu', () => {
      it('stops at 200 items with a 409, and takes one more once a place is free', async () => {
        await prisma.menuItem.createMany({
          data: Array.from({ length: 200 }, (_, i) => ({ restaurantId: R.CAP.id, name: `Dish ${i}`, price: 10, sortOrder: i })),
        });

        const res = await addItem('CAP', { name: 'One too many', price: 10 }).expect(409);
        expect(res.body.error).toMatchObject({ code: 'CONFLICT', details: { max_items: 200 } });
        expect(await prisma.menuItem.count({ where: { restaurantId: R.CAP.id } })).toBe(200);

        // An item already on a full menu can still be changed.
        const existing = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: R.CAP.id } });
        await http.patch(`/api/restaurants/${R.CAP.id}/menu-items/${existing.id}`).set(auth(R.CAP.token)).send({ price: 11 }).expect(200);

        await http.delete(`/api/restaurants/${R.CAP.id}/menu-items/${existing.id}`).set(auth(R.CAP.token)).expect(204);
        await addItem('CAP', { name: 'Now it fits', price: 10 }).expect(201);
      });

      it('lets only one of several simultaneous requests take the last place', async () => {
        await prisma.menuItem.deleteMany({ where: { restaurantId: R.CAP.id } });
        await prisma.menuItem.createMany({
          data: Array.from({ length: 199 }, (_, i) => ({ restaurantId: R.CAP.id, name: `Dish ${i}`, price: 10, sortOrder: i })),
        });

        const results = await Promise.all(Array.from({ length: 4 }, (_, i) => addItem('CAP', { name: `Racer ${i}`, price: 10 })));

        expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
        expect(await prisma.menuItem.count({ where: { restaurantId: R.CAP.id } })).toBe(200);
      });
    });
  });
});
