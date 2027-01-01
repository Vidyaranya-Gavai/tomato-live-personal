import { Injectable } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service.js';
import { OrderStatus } from '../generated/prisma/enums.js';
import type { OverviewQuery } from './admin.schemas.js';

export interface DurationStat {
  // The average in minutes, two decimals; null when no order had both ends of the stretch yet.
  minutes: number | null;
  // How many orders it is the average of.
  samples: number;
}

export interface AdminOverviewJson {
  date: string;
  tz: string;
  from: string;
  to: string;
  orders_total: number;
  orders_by_status: Record<OrderStatus, number>;
  online_riders: number;
  avg_minutes: {
    placed_to_accepted: DurationStat;
    ready_to_assigned: DurationStat;
    picked_to_delivered: DurationStat;
  };
}

// The average of `samples` durations given in seconds, as minutes.
export function toDurationStat(samples: number, averageSeconds: number | null): DurationStat {
  if (samples === 0 || averageSeconds === null) return { minutes: null, samples: 0 };
  return { minutes: Math.round((averageSeconds / 60) * 100) / 100, samples };
}

interface DayRow {
  day: string;
  from_ts: Date;
  to_ts: Date;
}

interface DurationRow {
  pa_n: number;
  pa_s: number | null;
  ra_n: number;
  ra_s: number | null;
  pd_n: number;
  pd_s: number | null;
}

@Injectable()
export class AdminOverviewService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(query: OverviewQuery): Promise<AdminOverviewJson> {
    const { day, from, to } = await this.window(query);

    const [byStatus, durations, onlineRiders] = await Promise.all([
      this.prisma.order.groupBy({ by: ['status'], where: { createdAt: { gte: from, lt: to } }, _count: { _all: true } }),
      this.durations(from, to),
      this.prisma.rider.count({ where: { status: 'ONLINE' } }),
    ]);

    const counts = Object.fromEntries(Object.values(OrderStatus).map((status) => [status, 0])) as Record<OrderStatus, number>;
    for (const row of byStatus) counts[row.status] = row._count._all;

    return {
      date: day,
      tz: query.tz,
      from: from.toISOString(),
      to: to.toISOString(),
      orders_total: Object.values(counts).reduce((sum, n) => sum + n, 0),
      orders_by_status: counts,
      online_riders: onlineRiders,
      avg_minutes: {
        placed_to_accepted: toDurationStat(durations.pa_n, durations.pa_s),
        ready_to_assigned: toDurationStat(durations.ra_n, durations.ra_s),
        picked_to_delivered: toDurationStat(durations.pd_n, durations.pd_s),
      },
    };
  }

  // Where the day starts and ends as instants. PostgreSQL works it out, so daylight saving and the
  // zone database are its, and "today" is by its clock like every other deadline in the service.
  private async window(query: OverviewQuery): Promise<{ day: string; from: Date; to: Date }> {
    const [row] = await this.prisma.$queryRaw<DayRow[]>`
      with d as (select coalesce(${query.date ?? null}::date, (now() at time zone ${query.tz}::text)::date) as day)
      select to_char(day, 'YYYY-MM-DD') as day,
             (day::timestamp at time zone ${query.tz}::text) as from_ts,
             ((day + 1)::timestamp at time zone ${query.tz}::text) as to_ts
      from d`;
    return { day: row!.day, from: row!.from_ts, to: row!.to_ts };
  }

  // Three averages over the orders created in the window, each over the orders that reached both of
  // its ends. Dispatch starts when an order is READY, so the hand-over to a rider always comes after
  // `ready_at`; the time it was assigned is the order's last RIDER_ASSIGNED event.
  private async durations(from: Date, to: Date): Promise<DurationRow> {
    const [row] = await this.prisma.$queryRaw<DurationRow[]>`
      select count(t.placed_to_accepted)::int as pa_n,  avg(t.placed_to_accepted)::float8 as pa_s,
             count(t.ready_to_assigned)::int as ra_n,   avg(t.ready_to_assigned)::float8 as ra_s,
             count(t.picked_to_delivered)::int as pd_n, avg(t.picked_to_delivered)::float8 as pd_s
      from (
        select extract(epoch from (o.accepted_at - o.created_at)) as placed_to_accepted,
               extract(epoch from (a.assigned_at - o.ready_at)) as ready_to_assigned,
               extract(epoch from (o.delivered_at - o.picked_up_at)) as picked_to_delivered
        from orders o
        left join lateral (
          select max(e.created_at) as assigned_at
          from order_events e
          where e.order_id = o.id and e.type = 'RIDER_ASSIGNED'
        ) a on true
        where o.created_at >= ${from}::timestamptz and o.created_at < ${to}::timestamptz
      ) t`;
    return row!;
  }
}
