import { vi } from 'vitest';
import type { PrismaService } from '../db/prisma.service.js';
import { AdminOverviewService, toDurationStat } from './admin-overview.service.js';

describe('toDurationStat', () => {
  it('turns seconds into minutes with two decimals', () => {
    expect(toDurationStat(3, 200)).toEqual({ minutes: 3.33, samples: 3 });
    expect(toDurationStat(1, 90)).toEqual({ minutes: 1.5, samples: 1 });
  });

  it('is null, with no samples, when no order has reached both ends', () => {
    expect(toDurationStat(0, null)).toEqual({ minutes: null, samples: 0 });
    expect(toDurationStat(0, 0)).toEqual({ minutes: null, samples: 0 });
  });

  it('keeps a genuine zero average (every order took no time) as 0, not null', () => {
    expect(toDurationStat(2, 0)).toEqual({ minutes: 0, samples: 2 });
  });
});

describe('AdminOverviewService', () => {
  const from = new Date('2027-03-04T18:30:00.000Z');
  const to = new Date('2027-03-05T18:30:00.000Z');
  const none = { pa_n: 0, pa_s: null, ra_n: 0, ra_s: null, pd_n: 0, pd_s: null };

  function build(opts: { groups?: { status: string; _count: { _all: number } }[]; durations?: object; online?: number } = {}) {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ day: '2027-03-05', from_ts: from, to_ts: to }])
      .mockResolvedValueOnce([opts.durations ?? none]);
    const groupBy = vi.fn().mockResolvedValue(opts.groups ?? []);
    const count = vi.fn().mockResolvedValue(opts.online ?? 0);
    const prisma = { $queryRaw: queryRaw, order: { groupBy }, rider: { count } } as unknown as PrismaService;
    return { service: new AdminOverviewService(prisma), groupBy, count };
  }

  it('lists every status, with 0 for the ones no order has', async () => {
    const { service } = build({ groups: [{ status: 'DELIVERED', _count: { _all: 4 } }] });
    const result = await service.overview({ tz: 'Asia/Kolkata' });
    expect(result.orders_by_status).toEqual({ PLACED: 0, ACCEPTED: 0, READY: 0, PICKED_UP: 0, DELIVERED: 4, CANCELLED: 0 });
  });

  it('totals the orders of the day', async () => {
    const { service } = build({
      groups: [
        { status: 'PLACED', _count: { _all: 2 } },
        { status: 'CANCELLED', _count: { _all: 1 } },
        { status: 'DELIVERED', _count: { _all: 4 } },
      ],
    });
    expect((await service.overview({ tz: 'Asia/Kolkata' })).orders_total).toBe(7);
  });

  it('counts the orders created inside the window PostgreSQL worked out', async () => {
    const { service, groupBy } = build();
    await service.overview({ date: '2027-03-05', tz: 'Asia/Kolkata' });
    expect(groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { createdAt: { gte: from, lt: to } } }));
  });

  it('echoes the day and zone it used, and the window as instants', async () => {
    const { service } = build();
    const result = await service.overview({ tz: 'Asia/Kolkata' });
    expect(result).toMatchObject({ date: '2027-03-05', tz: 'Asia/Kolkata', from: '2027-03-04T18:30:00.000Z', to: '2027-03-05T18:30:00.000Z' });
  });

  it('reports riders who are online now', async () => {
    const { service, count } = build({ online: 6 });
    expect((await service.overview({ tz: 'UTC' })).online_riders).toBe(6);
    expect(count).toHaveBeenCalledWith({ where: { status: 'ONLINE' } });
  });

  it('turns each average into minutes with its own sample size', async () => {
    const { service } = build({ durations: { pa_n: 2, pa_s: 180, ra_n: 1, ra_s: 45, pd_n: 0, pd_s: null } });
    const { avg_minutes } = await service.overview({ tz: 'Asia/Kolkata' });
    expect(avg_minutes).toEqual({
      placed_to_accepted: { minutes: 3, samples: 2 },
      ready_to_assigned: { minutes: 0.75, samples: 1 },
      picked_to_delivered: { minutes: null, samples: 0 },
    });
  });
});
