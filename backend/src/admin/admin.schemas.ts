import { z } from 'zod';
import { cursorParam } from '../common/pagination/page.js';
import { blankIsAbsent } from '../common/validation/query.js';
import { RiderStatus } from '../generated/prisma/enums.js';

// The admin map shows the whole fleet, so its pages are larger than the 20 to 50 of the other lists.
export const RIDERS_DEFAULT_LIMIT = 200;
export const RIDERS_MAX_LIMIT = 500;

export const adminRidersQuerySchema = z.object({
  status: blankIsAbsent(z.enum(RiderStatus).optional()).describe('Only riders with this status'),
  limit: z.coerce.number().int().min(1).max(RIDERS_MAX_LIMIT).default(RIDERS_DEFAULT_LIMIT),
  cursor: cursorParam,
});
export type AdminRidersQuery = z.infer<typeof adminRidersQuerySchema>;

// "Today" depends on where the day starts. The product runs in India, so that is the default; a
// dashboard elsewhere passes its own zone.
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

// A zone name as PostgreSQL will read it. The pattern keeps out offsets such as "+05:30", which
// PostgreSQL reads with the sign the other way round, and Intl then checks the name really exists.
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;
const isTimeZone = (name: string): boolean => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
};

export const overviewQuerySchema = z.object({
  date: blankIsAbsent(z.iso.date().optional()).describe('The day to report, as YYYY-MM-DD in `tz`. Default: today in `tz`'),
  tz: blankIsAbsent(
    z.string().regex(ZONE_NAME, 'Use a time zone name such as Asia/Kolkata').refine(isTimeZone, 'Not a known time zone').default(DEFAULT_TIME_ZONE),
  ).describe(`An IANA time zone name, where the day starts and ends. Default: ${DEFAULT_TIME_ZONE}`),
});
export type OverviewQuery = z.infer<typeof overviewQuerySchema>;
