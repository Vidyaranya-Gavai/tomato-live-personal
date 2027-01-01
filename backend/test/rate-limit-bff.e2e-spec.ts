import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { vi } from 'vitest';

// The limiter on, and the proxy secret set, BEFORE the app is imported: both are read when AppModule loads.
const { SECRET } = vi.hoisted(() => {
  const secret = 'bff-e2e-secret-'.padEnd(48, 'x');
  process.env.RATE_LIMIT_ENABLED = 'true';
  process.env.BFF_SHARED_SECRET = secret;
  return { SECRET: secret };
});

import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { PrismaService } from '../src/db/prisma.service.js';
import { LIMITS } from '../src/rate-limit/rate-limit.decorators.js';
import { RedisService } from '../src/redis/redis.service.js';

// What the frontends' server-side proxy relies on: behind it every request comes from one address, so the
// sign-in limit (per IP) would be shared by every visitor, unless the proxy can say who the visitor is.
// It can, by sending X-Client-IP together with the shared secret in X-BFF-Secret; without the secret that
// header must do nothing. Runs against the real Postgres and Redis in .env.
describe('rate limiting behind the frontend proxy (e2e)', () => {
  let app: INestApplication<App>;
  let redis: RedisService;
  let prisma: PrismaService;
  let http: ReturnType<typeof request>;

  const usedAddresses: string[] = [];
  // The proxy's own address as the app sees it (one trusted hop: the first X-Forwarded-For entry). Every test
  // gets its own, so counters from other tests and earlier runs never interfere.
  const fresh = () => {
    const ip = `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${(randomBytes(1)[0]! % 250) + 1}`;
    usedAddresses.push(ip);
    return ip;
  };

  // One password guess. `proxy` is the connection address; `via` what the proxy adds.
  const login = (proxy: string, via: { secret?: string; clientIp?: string } = {}, password = 'wrong-password') => {
    let req = http.post('/api/auth/login').set('X-Forwarded-For', proxy);
    if (via.secret !== undefined) req = req.set('X-BFF-Secret', via.secret);
    if (via.clientIp !== undefined) req = req.set('X-Client-IP', via.clientIp);
    return req.send({ email: 'nobody@example.test', password });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    setupApp(app, { trustProxyHops: 1 });
    await app.init();
    redis = app.get(RedisService);
    prisma = app.get(PrismaService);
    http = request(app.getHttpServer());
  });

  afterAll(async () => {
    for (const address of usedAddresses) {
      const keys = await redis.keys(`rl:*${address}*`);
      if (keys.length > 0) await redis.del(...keys);
    }
    await app.close();
  });

  it('gives each visitor behind the proxy their own sign-in limit', async () => {
    const proxy = fresh();
    const alice = fresh();
    const bob = fresh();

    for (let i = 0; i < LIMITS.login; i++) await login(proxy, { secret: SECRET, clientIp: alice }).expect(401);
    const blocked = await login(proxy, { secret: SECRET, clientIp: alice }).expect(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');

    // Same proxy, same connection address, a different visitor: not affected.
    await login(proxy, { secret: SECRET, clientIp: bob }).expect(401);
  });

  it('follows the visitor, not the proxy: the same client through different proxy addresses shares one limit', async () => {
    const visitor = fresh();
    for (let i = 0; i < LIMITS.login; i++) await login(fresh(), { secret: SECRET, clientIp: visitor }).expect(401);
    await login(fresh(), { secret: SECRET, clientIp: visitor }).expect(429);
  });

  it('counts two addresses in the same IPv6 /64 as one visitor', async () => {
    // A /64 is the first four groups: these two addresses share one, the third is in the next one.
    const site = `2001:db8:${randomBytes(2).toString('hex')}`;
    usedAddresses.push(site);
    const proxy = fresh();

    for (let i = 0; i < LIMITS.login; i++) await login(proxy, { secret: SECRET, clientIp: `${site}:1::1` }).expect(401);
    await login(proxy, { secret: SECRET, clientIp: `${site}:1::2` }).expect(429);
    await login(proxy, { secret: SECRET, clientIp: `${site}:2::1` }).expect(401);
  });

  describe('when the caller is not the proxy', () => {
    // Ten guesses, each claiming a different visitor: if the claim counted, none would ever be blocked.
    async function eleventhGuessStatus(via: (claimed: string) => { secret?: string; clientIp?: string }) {
      const connection = fresh();
      for (let i = 0; i < LIMITS.login; i++) await login(connection, via(fresh())).expect(401);
      return (await login(connection, via(fresh()))).status;
    }

    it('ignores X-Client-IP when X-BFF-Secret is missing', async () => {
      expect(await eleventhGuessStatus((clientIp) => ({ clientIp }))).toBe(429);
    });

    it('ignores X-Client-IP when X-BFF-Secret is wrong', async () => {
      expect(await eleventhGuessStatus((clientIp) => ({ secret: `${SECRET}x`, clientIp }))).toBe(429);
      expect(await eleventhGuessStatus((clientIp) => ({ secret: SECRET.slice(1), clientIp }))).toBe(429);
      expect(await eleventhGuessStatus((clientIp) => ({ secret: '', clientIp }))).toBe(429);
    });

    it('cannot borrow someone else’s allowance either: a blocked visitor stays blocked for a caller who names them without the secret', async () => {
      const proxy = fresh();
      const victim = fresh();
      for (let i = 0; i < LIMITS.login; i++) await login(proxy, { secret: SECRET, clientIp: victim }).expect(401);
      await login(proxy, { secret: SECRET, clientIp: victim }).expect(429);

      // An outsider naming the victim (without the secret) is counted on their own address, so they are neither
      // blocked by the victim's counter nor able to use it up.
      const outsider = fresh();
      await login(outsider, { clientIp: victim }).expect(401);
    });
  });

  it('falls back to the connection address when the proxy proves itself but sends no usable address', async () => {
    const proxy = fresh();
    for (let i = 0; i < LIMITS.login; i++) await login(proxy, { secret: SECRET, clientIp: 'not-an-ip' }).expect(401);
    await login(proxy, { secret: SECRET }).expect(429); // no address at all: the same bucket
  });

  it('counts a signed-in user as that user, whatever the headers say', async () => {
    const proxy = fresh();
    const actors = await http.post('/api/eval/actors').set('X-Forwarded-For', proxy).send({ customers: 1, near: { lat: 18.5, lng: 73.8 } }).expect(201);
    const customer = actors.body.customers[0] as { id: string; token: string };
    const claimed = fresh();

    await http
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${customer.token}`)
      .set('X-Forwarded-For', proxy)
      .set('X-BFF-Secret', SECRET)
      .set('X-Client-IP', claimed)
      .expect(200);

    expect(await redis.keys(`rl:*user:${customer.id}*`)).not.toHaveLength(0);
    expect(await redis.keys(`rl:*${claimed}*`)).toHaveLength(0);

    await prisma.user.deleteMany({ where: { id: customer.id } });
  });

  it('never lets the secret appear in an answer', async () => {
    const res = await login(fresh(), { secret: SECRET, clientIp: fresh() }).expect(401);
    expect(JSON.stringify(res.body) + JSON.stringify(res.headers)).not.toContain(SECRET);
  });
});
