import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { PasswordService } from '../src/auth/password.service.js';
import { PrismaService } from '../src/db/prisma.service.js';
import { CUSTOMERS, RESTAURANTS, RIDERS } from '../src/seed/seed-data.js';
import { seedDatabase, SeedRefused } from '../src/seed/seed.js';

// The seed on the real Postgres in .env. Every test seeds under its own email domain, so it can never meet (or delete)
// the accounts of a developer's real seed, and everything it creates is removed afterwards.
describe('db:seed (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;
  const domains: string[] = [];
  const PASSWORD = 'seed-e2e-password';
  const MENU_ITEMS = RESTAURANTS.reduce((sum, r) => sum + r.menu.length, 0);
  const ACCOUNTS = CUSTOMERS.length + RIDERS.length + RESTAURANTS.length;

  const newDomain = () => {
    const domain = `seed-e2e-${randomBytes(5).toString('hex')}.test`;
    domains.push(domain);
    return domain;
  };
  const seed = (emailDomain: string, password = PASSWORD) => seedDatabase(prisma, { password, nodeEnv: 'test', emailDomain });
  const usersOf = (domain: string) => prisma.user.findMany({ where: { email: { endsWith: `@${domain}` } }, orderBy: { email: 'asc' } });
  const restaurantsOf = (domain: string) => prisma.restaurant.findMany({ where: { owner: { email: { endsWith: `@${domain}` } } }, orderBy: { name: 'asc' } });
  const itemsOf = (domain: string) => prisma.menuItem.findMany({ where: { restaurant: { owner: { email: { endsWith: `@${domain}` } } } } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    http = request(app.getHttpServer());
  });

  afterAll(async () => {
    for (const domain of domains) {
      const users = await prisma.user.findMany({ where: { email: { endsWith: `@${domain}` } }, select: { id: true } });
      const ids = users.map((u) => u.id);
      const orders = await prisma.order.findMany({ where: { customerId: { in: ids } }, select: { id: true } });
      const orderIds = orders.map((o) => o.id);
      await prisma.idempotencyKey.deleteMany({ where: { customerId: { in: ids } } });
      await prisma.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
      await prisma.restaurant.deleteMany({ where: { ownerUserId: { in: ids } } }); // its menu items go with it
      await prisma.rider.deleteMany({ where: { id: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await app.close();
  });

  describe('the first run', () => {
    const domain = newDomain();
    let report: Awaited<ReturnType<typeof seed>>;

    beforeAll(async () => {
      report = await seed(domain);
    });

    it('adds 3 customers, 6 riders and 6 restaurant owners, and reports it', () => {
      expect(report.created).toEqual({ users: ACCOUNTS, restaurants: 6, menuItems: MENU_ITEMS });
      expect(report.alreadyThere).toEqual({ users: 0, restaurants: 0, menuItems: 0 });
      expect(report.accounts).toHaveLength(15);
      expect(ACCOUNTS).toBe(15);
    });

    it('gives the accounts the roles, names and emails it lists', async () => {
      const users = await usersOf(domain);
      expect(users.filter((u) => u.role === 'CUSTOMER')).toHaveLength(3);
      expect(users.filter((u) => u.role === 'RIDER')).toHaveLength(6);
      expect(users.filter((u) => u.role === 'RESTAURANT')).toHaveLength(6);
      expect(users.map((u) => u.email)).toEqual(expect.arrayContaining([`customer1@${domain}`, `rider6@${domain}`, `restaurant3@${domain}`]));
      expect(users.find((u) => u.email === `customer1@${domain}`)!.name).toBe(CUSTOMERS[0]!.name);
    });

    it('gives every customer a default drop-off in Pune', async () => {
      const customers = (await usersOf(domain)).filter((u) => u.role === 'CUSTOMER');
      for (const customer of customers) {
        expect(customer.defaultLat).toBeGreaterThan(18.4);
        expect(customer.defaultLat).toBeLessThan(18.6);
        expect(customer.defaultLng).toBeGreaterThan(73.7);
        expect(customer.defaultLng).toBeLessThan(74);
      }
    });

    it('makes every rider a rider: a riders row, offline, room for 2 orders, nothing held', async () => {
      const riderUsers = (await usersOf(domain)).filter((u) => u.role === 'RIDER');
      const rows = await prisma.rider.findMany({ where: { id: { in: riderUsers.map((u) => u.id) } } });
      expect(rows).toHaveLength(6);
      for (const row of rows) expect(row).toMatchObject({ status: 'OFFLINE', capacity: 2, activeLoad: 0, reserved: 0 });
    });

    it('creates the 6 restaurants with their owners, places, prep times, open', async () => {
      const restaurants = await restaurantsOf(domain);
      expect(restaurants.map((r) => r.name).sort()).toEqual(RESTAURANTS.map((r) => r.name).sort());
      for (const spec of RESTAURANTS) {
        const row = restaurants.find((r) => r.name === spec.name)!;
        expect(row).toMatchObject({ lat: spec.lat, lng: spec.lng, avgPrepMin: spec.avgPrepMin, isOpen: true });
      }
    });

    it('gives each restaurant its menu, in order, available', async () => {
      const restaurants = await restaurantsOf(domain);
      for (const spec of RESTAURANTS) {
        const restaurant = restaurants.find((r) => r.name === spec.name)!;
        const items = await prisma.menuItem.findMany({ where: { restaurantId: restaurant.id }, orderBy: { sortOrder: 'asc' } });
        expect(items.map((i) => i.name)).toEqual(spec.menu.map((i) => i.name));
        expect(items.map((i) => Number(i.price))).toEqual(spec.menu.map((i) => i.price));
        expect(items.every((i) => i.isAvailable)).toBe(true);
      }
    });

    it('lets every account sign in with the password, through the real login', async () => {
      for (const email of [`customer2@${domain}`, `rider4@${domain}`, `restaurant6@${domain}`]) {
        const res = await http.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200);
        expect(res.body.user.email).toBe(email);
      }
      await http.post('/api/auth/login').send({ email: `customer2@${domain}`, password: 'another-password' }).expect(401);
    });

    it('is usable end to end: a seeded customer finds a seeded restaurant and orders from its menu', async () => {
      const login = await http.post('/api/auth/login').send({ email: `customer1@${domain}`, password: PASSWORD }).expect(200);
      const token = login.body.access_token as string;

      const list = await http.get('/api/restaurants').query({ near_lat: 18.5204, near_lng: 73.8567, limit: 50 }).expect(200);
      const listed = (list.body.restaurants as { id: string; name: string }[]).filter((r) => RESTAURANTS.some((spec) => spec.name === r.name));
      expect(listed.length).toBeGreaterThanOrEqual(6);

      const restaurant = (await restaurantsOf(domain)).find((r) => r.name === 'Deccan Dosa Corner')!;
      const dosa = (await prisma.menuItem.findFirst({ where: { restaurantId: restaurant.id, name: 'Masala dosa' } }))!;
      const order = await http
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ restaurant_id: restaurant.id, items: [{ menu_item_id: dosa.id, quantity: 2 }] })
        .expect(201);

      // Priced from the menu, delivered to the customer's default drop-off (no address in the request).
      expect(order.body.total).toBe(180);
      expect(order.body.dropoff.lat).toBeCloseTo(CUSTOMERS[0]!.lat!, 5);
    });
  });

  describe('a second run', () => {
    it('adds nothing, says everything was already there, and leaves every row as it was', async () => {
      const domain = newDomain();
      await seed(domain);
      const before = { users: await usersOf(domain), restaurants: await restaurantsOf(domain), items: await itemsOf(domain) };

      const again = await seed(domain);

      expect(again.created).toEqual({ users: 0, restaurants: 0, menuItems: 0 });
      expect(again.alreadyThere).toEqual({ users: ACCOUNTS, restaurants: 6, menuItems: MENU_ITEMS });
      expect(await usersOf(domain)).toEqual(before.users);
      expect(await restaurantsOf(domain)).toEqual(before.restaurants);
      expect((await itemsOf(domain)).map((i) => i.id).sort()).toEqual(before.items.map((i) => i.id).sort());
    });

    it('is the same however often it runs', async () => {
      const domain = newDomain();
      for (let i = 0; i < 3; i++) await seed(domain);
      expect(await usersOf(domain)).toHaveLength(ACCOUNTS);
      expect(await restaurantsOf(domain)).toHaveLength(6);
      expect(await itemsOf(domain)).toHaveLength(MENU_ITEMS);
      expect(await prisma.rider.count({ where: { user: { email: { endsWith: `@${domain}` } } } })).toBe(6);
    });
  });

  describe('two runs at once', () => {
    it('add everything once, not twice', async () => {
      const domain = newDomain();
      const reports = await Promise.all([seed(domain), seed(domain), seed(domain)]);

      expect(await usersOf(domain)).toHaveLength(ACCOUNTS);
      expect(await restaurantsOf(domain)).toHaveLength(6);
      expect(await itemsOf(domain)).toHaveLength(MENU_ITEMS);
      // Between them they added each thing exactly once.
      expect(reports.reduce((sum, r) => sum + r.created.users, 0)).toBe(ACCOUNTS);
      expect(reports.reduce((sum, r) => sum + r.created.menuItems, 0)).toBe(MENU_ITEMS);
    });
  });

  describe('what it leaves alone', () => {
    it('keeps edits people made: a price, a closed restaurant, a new name, a changed customer name', async () => {
      const domain = newDomain();
      await seed(domain);

      const dosa = (await prisma.restaurant.findFirstOrThrow({ where: { name: 'Deccan Dosa Corner', owner: { email: `restaurant4@${domain}` } } }));
      const masala = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: dosa.id, name: 'Masala dosa' } });
      await prisma.menuItem.update({ where: { id: masala.id }, data: { price: 999, isAvailable: false } });
      await prisma.restaurant.update({ where: { id: dosa.id }, data: { isOpen: false, name: 'Renamed Corner' } });
      await prisma.user.update({ where: { email: `customer1@${domain}` }, data: { name: 'Someone Else' } });

      const again = await seed(domain);

      expect(again.created).toEqual({ users: 0, restaurants: 0, menuItems: 0 });
      expect(await prisma.menuItem.findUniqueOrThrow({ where: { id: masala.id } })).toMatchObject({ isAvailable: false });
      expect(Number((await prisma.menuItem.findUniqueOrThrow({ where: { id: masala.id } })).price)).toBe(999);
      expect(await prisma.restaurant.findUniqueOrThrow({ where: { id: dosa.id } })).toMatchObject({ isOpen: false, name: 'Renamed Corner' });
      expect((await prisma.user.findUniqueOrThrow({ where: { email: `customer1@${domain}` } })).name).toBe('Someone Else');
      expect(await restaurantsOf(domain)).toHaveLength(6); // the renamed one was not added a second time
    });

    it('does not change the password of an account that exists, even if SEED_PASSWORD is different this time', async () => {
      const domain = newDomain();
      await seed(domain, 'the-first-password');
      await seed(domain, 'the-second-password');

      const passwords = new PasswordService();
      const user = await prisma.user.findUniqueOrThrow({ where: { email: `rider1@${domain}` } });
      expect(await passwords.verify('the-first-password', user.passwordHash)).toBe(true);
      expect(await passwords.verify('the-second-password', user.passwordHash)).toBe(false);
    });

    it('puts back what was deleted: a menu item and a rider row', async () => {
      const domain = newDomain();
      await seed(domain);

      const restaurant = await prisma.restaurant.findFirstOrThrow({ where: { owner: { email: `restaurant4@${domain}` } } });
      await prisma.menuItem.deleteMany({ where: { restaurantId: restaurant.id, name: 'Idli sambar' } });
      const rider = await prisma.user.findUniqueOrThrow({ where: { email: `rider1@${domain}` } });
      await prisma.rider.delete({ where: { id: rider.id } });

      const again = await seed(domain);

      expect(again.created).toEqual({ users: 0, restaurants: 0, menuItems: 1 });
      expect(await prisma.menuItem.count({ where: { restaurantId: restaurant.id, name: 'Idli sambar' } })).toBe(1);
      expect(await prisma.rider.findUnique({ where: { id: rider.id } })).toMatchObject({ status: 'OFFLINE', capacity: 2 });
    });
  });

  describe('refusals', () => {
    it('will not run in production, and writes nothing', async () => {
      const domain = newDomain();
      await expect(seedDatabase(prisma, { password: PASSWORD, nodeEnv: 'production', emailDomain: domain })).rejects.toThrow(/production/);
      expect(await usersOf(domain)).toHaveLength(0);
    });

    it('will not run without a password, and writes nothing', async () => {
      const domain = newDomain();
      await expect(seedDatabase(prisma, { password: '', nodeEnv: 'development', emailDomain: domain })).rejects.toThrow(/SEED_PASSWORD/);
      expect(await usersOf(domain)).toHaveLength(0);
    });

    it('stops, and writes nothing at all, when an email it needs belongs to someone in another role', async () => {
      const domain = newDomain();
      // restaurant5 is near the end of the run, so by then the customers, riders and four restaurants are already written.
      await prisma.user.create({ data: { role: 'CUSTOMER', name: 'Squatter', email: `restaurant5@${domain}`, passwordHash: '!' } });

      await expect(seed(domain)).rejects.toThrow(SeedRefused);
      await expect(seed(domain)).rejects.toThrow(`restaurant5@${domain}`);

      // Only the squatter exists: the attempt rolled back whole.
      expect(await usersOf(domain)).toHaveLength(1);
      expect(await restaurantsOf(domain)).toHaveLength(0);
      expect(await itemsOf(domain)).toHaveLength(0);
    });
  });
});
