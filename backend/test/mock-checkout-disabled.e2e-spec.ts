import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { vi } from 'vitest';

// Off, which is the default: a customer must not be able to mark an order paid without paying.
vi.hoisted(() => {
  process.env.MOCK_PAYMENTS_ENABLED = 'false';
});

import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { PrismaService } from '../src/db/prisma.service.js';

describe('POST /api/payments/mock-checkout with mock payments off (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;
  let customer: { id: string; token: string };
  let restaurant: { id: string };
  let orderId: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    // rawBody, as main.ts does: the webhook's signature is over the exact bytes
    app = moduleRef.createNestApplication({ rawBody: true });
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    http = request(app.getHttpServer());

    const actors = await http.post('/api/eval/actors').send({ restaurants: 1, customers: 1 }).expect(201);
    customer = actors.body.customers[0];
    restaurant = actors.body.restaurants[0];
    const placed = await http
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ restaurant_id: restaurant.id, items: [{ name: 'Naan', quantity: 1, price: 30 }] })
      .expect(201);
    orderId = placed.body.id;
  });

  afterAll(async () => {
    const owner = await prisma.restaurant.findUnique({ where: { id: restaurant.id }, select: { ownerUserId: true } });
    await prisma.orderEvent.deleteMany({ where: { orderId } });
    await prisma.order.deleteMany({ where: { customerId: customer.id } });
    await prisma.idempotencyKey.deleteMany({ where: { customerId: customer.id } });
    await prisma.restaurant.deleteMany({ where: { id: restaurant.id } });
    await prisma.user.deleteMany({ where: { id: { in: [customer.id, ...(owner ? [owner.ownerUserId] : [])] } } });
    await app.close();
  });

  it('answers 404, as if the route did not exist, and the order stays unpaid', async () => {
    const res = await http.post('/api/payments/mock-checkout').set('Authorization', `Bearer ${customer.token}`).send({ order_id: orderId }).expect(404);

    expect(res.body.error.code).toBe('NOT_FOUND');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).paymentStatus).toBe('PENDING');
    expect(await prisma.paymentEvent.count({ where: { orderId } })).toBe(0);
  });

  it('still asks for a sign-in first', async () => {
    await http.post('/api/payments/mock-checkout').send({ order_id: orderId }).expect(401);
  });

  it('leaves the real webhook alone', async () => {
    // unsigned, so refused as always: the webhook does not depend on the flag
    await http.post('/api/payments/webhook').send({ id: 'evt_x', type: 'payment.succeeded', data: {} }).expect(401);
  });
});
