import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { vi } from 'vitest';

// The mock checkout only exists when this is on; the suite for it being off is mock-checkout-disabled.
vi.hoisted(() => {
  process.env.MOCK_PAYMENTS_ENABLED = 'true';
});

import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { PrismaService } from '../src/db/prisma.service.js';
import { signWebhook } from '../src/payments/webhook-signature.js';

// Runs against the real Postgres and Redis in .env, which must have EVAL_ENDPOINTS_ENABLED=true.
// Everything it creates is removed afterwards.
describe('POST /api/payments/mock-checkout (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;
  let secret: string;

  let customers: { id: string; token: string }[];
  let restaurant: { id: string; token: string };
  let riderActor: { id: string; token: string };
  const orderIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const pay = (token: string | undefined, orderId: unknown) => {
    const req = http.post('/api/payments/mock-checkout');
    if (token) req.set(auth(token));
    return req.send({ order_id: orderId });
  };
  async function makeOrder(items: object[] = [{ name: 'Paneer Tikka', quantity: 2, price: 250 }], customer = customers[0]!) {
    const res = await http
      .post('/api/orders')
      .set(auth(customer.token))
      .set('Idempotency-Key', randomUUID())
      .send({ restaurant_id: restaurant.id, items })
      .expect(201);
    orderIds.push(res.body.id);
    return res.body.id as string;
  }
  const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const receipts = (orderId: string) => prisma.orderEvent.count({ where: { orderId, type: 'PAYMENT_RECEIVED' } });
  const accept = (orderId: string) => http.post(`/api/orders/${orderId}/status`).set(auth(restaurant.token)).send({ status: 'ACCEPTED' });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    // rawBody, as main.ts does, for the one test that plays the real provider
    app = moduleRef.createNestApplication({ rawBody: true });
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    http = request(app.getHttpServer());
    secret = app.get(ConfigService).getOrThrow<string>('PAYMENT_WEBHOOK_SECRET');

    const actors = await http.post('/api/eval/actors').send({ restaurants: 1, customers: 2, riders: 1, near: { lat: 18.5204, lng: 73.8567 } }).expect(201);
    customers = actors.body.customers;
    restaurant = actors.body.restaurants[0];
    riderActor = actors.body.riders[0];
  });

  afterAll(async () => {
    const owner = await prisma.restaurant.findUnique({ where: { id: restaurant.id }, select: { ownerUserId: true } });
    const customerIds = customers.map((c) => c.id);
    const users = [...customerIds, riderActor.id, ...(owner ? [owner.ownerUserId] : [])];

    await prisma.paymentEvent.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderEvent.deleteMany({ where: { order: { customerId: { in: customerIds } } } });
    await prisma.order.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.idempotencyKey.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.restaurant.deleteMany({ where: { id: restaurant.id } });
    await prisma.rider.deleteMany({ where: { id: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  });

  it('pays for the order: it becomes PAID, with the receipt on its timeline', async () => {
    const id = await makeOrder();
    expect((await orderRow(id)).paymentStatus).toBe('PENDING');

    const res = await pay(customers[0]!.token, id).expect(200);

    expect(res.body).toEqual({ result: 'processed', payment_status: 'PAID' });
    expect((await orderRow(id)).paymentStatus).toBe('PAID');
    expect(await receipts(id)).toBe(1);
  });

  it('goes through the real event handler: the payment is recorded as a provider event, for exactly the order total', async () => {
    const id = await makeOrder([{ name: 'Naan', quantity: 3, price: 33.5 }]);
    await pay(customers[0]!.token, id).expect(200);

    const recorded = await prisma.paymentEvent.findUniqueOrThrow({ where: { id: `evt_mock_${id}` } });
    expect(recorded).toMatchObject({ type: 'payment.succeeded', orderId: id, outcome: 'PROCESSED' });
    expect(Number(recorded.amount)).toBe(100.5);
    const event = await prisma.orderEvent.findFirstOrThrow({ where: { orderId: id, type: 'PAYMENT_RECEIVED' } });
    expect(event.payload).toMatchObject({ payment_event_id: `evt_mock_${id}`, amount: '100.50' });
  });

  it('lets the restaurant accept the order afterwards, and not before', async () => {
    const id = await makeOrder();
    const early = await accept(id).expect(409);
    expect(early.body.error.code).toBe('PAYMENT_REQUIRED');

    await pay(customers[0]!.token, id).expect(200);
    await accept(id).expect(200);
    expect((await orderRow(id)).status).toBe('ACCEPTED');
  });

  it('pays the right amount for a total with paise, and for a menu order', async () => {
    const id = await makeOrder([{ name: 'Tea', quantity: 1, price: 12.5 }, { name: 'Bun', quantity: 3, price: 7.15 }]);
    expect(Number((await orderRow(id)).total)).toBe(33.95);
    expect((await pay(customers[0]!.token, id).expect(200)).body.result).toBe('processed');
  });

  it('answers "duplicate" when pressed again, and records no second payment', async () => {
    const id = await makeOrder();
    await pay(customers[0]!.token, id).expect(200);

    const again = await pay(customers[0]!.token, id).expect(200);

    expect(again.body).toEqual({ result: 'duplicate', payment_status: 'PAID' });
    expect(await receipts(id)).toBe(1);
  });

  it('applies the payment once when pressed several times at the same moment', async () => {
    const id = await makeOrder();
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(customers[0]!.token, id)));

    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.map((r) => r.body.result).sort()).toEqual(['duplicate', 'duplicate', 'duplicate', 'duplicate', 'processed']);
    expect(await receipts(id)).toBe(1);
  });

  it('says "ignored, already paid" for an order the real provider already paid', async () => {
    const id = await makeOrder();
    const body = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: id, amount: 500 } });
    await prisma.paymentEvent.deleteMany({ where: { id: JSON.parse(body).id } });
    await http
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signWebhook(secret, body, Math.floor(Date.now() / 1000)))
      .send(body)
      .expect(200);
    orderIds.push(JSON.parse(body).id); // removed with the order's payment events below

    const res = await pay(customers[0]!.token, id).expect(200);

    expect(res.body).toEqual({ result: 'ignored', reason: 'ALREADY_PAID', payment_status: 'PAID' });
    expect(await receipts(id)).toBe(1);
  });

  it('refuses to pay for a cancelled order', async () => {
    const id = await makeOrder();
    await http.post(`/api/orders/${id}/status`).set(auth(customers[0]!.token)).send({ status: 'CANCELLED' }).expect(200);

    const res = await pay(customers[0]!.token, id).expect(409);

    expect(res.body.error.code).toBe('CONFLICT');
    expect((await orderRow(id)).paymentStatus).toBe('PENDING');
  });

  describe('who may pay', () => {
    it('answers 404, not 403, when the order belongs to another customer, and pays nothing', async () => {
      const id = await makeOrder();
      const res = await pay(customers[1]!.token, id).expect(404);
      expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Order not found' });
      expect((await orderRow(id)).paymentStatus).toBe('PENDING');
    });

    it('answers 404 for an order that does not exist', async () => {
      await pay(customers[0]!.token, randomUUID()).expect(404);
    });

    it('needs a sign-in, and a customer account', async () => {
      const id = await makeOrder();
      await pay(undefined, id).expect(401);
      await pay(restaurant.token, id).expect(403);
      await pay(riderActor.token, id).expect(403);
      expect((await orderRow(id)).paymentStatus).toBe('PENDING');
    });
  });

  describe('refuses a request that is not well-formed', () => {
    it.each([
      ['an order id that is not a uuid', 'not-a-uuid'],
      ['a number for the id', 5],
      ['no id', undefined],
    ])('%s', async (_name, value) => {
      const res = await pay(customers[0]!.token, value).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.details.errors[0].field).toBe('order_id');
    });

    it('and takes no amount from the caller', async () => {
      const id = await makeOrder();
      // Whatever the body says, what is paid is what the order costs.
      await http.post('/api/payments/mock-checkout').set(auth(customers[0]!.token)).send({ order_id: id, amount: 1 }).expect(200);
      const recorded = await prisma.paymentEvent.findUniqueOrThrow({ where: { id: `evt_mock_${id}` } });
      expect(Number(recorded.amount)).toBe(500);
      expect(recorded.outcome).toBe('PROCESSED');
    });
  });
});
