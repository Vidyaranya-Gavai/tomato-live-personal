import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import { riderStateShape } from '../riders/riders.responses.js';
import type { AdminOverviewJson, DurationStat } from './admin-overview.service.js';
import type { AdminRiderJson, AdminRiderListJson } from './admin-riders.service.js';

// Response schemas for the OpenAPI document; the checks at the bottom keep them identical to
// what the code returns.

export const adminRiderSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    ...riderStateShape,
  })
  .meta({ id: 'AdminRider' });

export const adminRiderListSchema = z
  .object({
    riders: z.array(adminRiderSchema),
    next_cursor: z.string().nullable().describe('Pass as `cursor` for the next page; null on the last page'),
  })
  .meta({ id: 'AdminRiderList' });

const durationStatSchema = z
  .object({
    minutes: z.number().nullable().describe('The average, two decimals; null when no order has reached both ends yet'),
    samples: z.number().int().describe('How many orders the average is over'),
  })
  .meta({ id: 'DurationStat' });

const count = z.number().int();

export const adminOverviewSchema = z
  .object({
    date: z.string().describe('The day reported, YYYY-MM-DD in `tz`'),
    tz: z.string(),
    from: z.iso.datetime().describe('Start of that day in `tz`, inclusive'),
    to: z.iso.datetime().describe('End of that day in `tz`, exclusive'),
    orders_total: count.describe('Orders created in the day'),
    orders_by_status: z
      .object({ PLACED: count, ACCEPTED: count, READY: count, PICKED_UP: count, DELIVERED: count, CANCELLED: count })
      .describe('Those orders by the status they have now'),
    online_riders: count.describe('Riders who are ONLINE right now, whatever the date asked for'),
    avg_minutes: z
      .object({
        placed_to_accepted: durationStatSchema.describe('From the order being placed to the restaurant accepting it'),
        ready_to_assigned: durationStatSchema.describe('From the order being READY to a rider being assigned'),
        picked_to_delivered: durationStatSchema.describe('From pick-up to delivery'),
      })
      .describe('Each average is over the orders created in the day that have reached both ends of that stretch'),
  })
  .meta({ id: 'AdminOverview' });

assertSameShape<Equal<z.infer<typeof adminRiderSchema>, AdminRiderJson>>();
assertSameShape<Equal<z.infer<typeof adminRiderListSchema>, AdminRiderListJson>>();
assertSameShape<Equal<z.infer<typeof durationStatSchema>, DurationStat>>();
assertSameShape<Equal<z.infer<typeof adminOverviewSchema>, AdminOverviewJson>>();
