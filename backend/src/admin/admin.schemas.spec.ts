import { adminRidersQuerySchema, DEFAULT_TIME_ZONE, overviewQuerySchema } from './admin.schemas.js';

describe('adminRidersQuerySchema', () => {
  it('pages of 200 unless asked otherwise, and no filter', () => {
    expect(adminRidersQuerySchema.parse({})).toEqual({ limit: 200 });
  });

  it('reads the limit from the query string', () => {
    expect(adminRidersQuerySchema.parse({ limit: '500' }).limit).toBe(500);
    expect(adminRidersQuerySchema.parse({ limit: '1' }).limit).toBe(1);
  });

  it.each(['0', '501', '-1', '2.5', 'many'])('refuses a limit of %s', (limit) => {
    expect(adminRidersQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it('takes a rider status, and treats an empty one as not given', () => {
    expect(adminRidersQuerySchema.parse({ status: 'ONLINE' }).status).toBe('ONLINE');
    expect(adminRidersQuerySchema.parse({ status: 'OFFLINE' }).status).toBe('OFFLINE');
    expect(adminRidersQuerySchema.parse({ status: '' }).status).toBeUndefined();
  });

  it('refuses a status a rider cannot have', () => {
    expect(adminRidersQuerySchema.safeParse({ status: 'BUSY' }).success).toBe(false);
  });
});

describe('overviewQuerySchema', () => {
  it('means today in India when nothing is given', () => {
    expect(overviewQuerySchema.parse({})).toEqual({ tz: DEFAULT_TIME_ZONE });
    expect(DEFAULT_TIME_ZONE).toBe('Asia/Kolkata');
  });

  it('treats empty values as not given', () => {
    expect(overviewQuerySchema.parse({ date: '', tz: '' })).toEqual({ tz: DEFAULT_TIME_ZONE });
  });

  it('takes a calendar date and a zone', () => {
    expect(overviewQuerySchema.parse({ date: '2027-03-05', tz: 'UTC' })).toEqual({ date: '2027-03-05', tz: 'UTC' });
    expect(overviewQuerySchema.parse({ tz: 'America/Argentina/Buenos_Aires' }).tz).toBe('America/Argentina/Buenos_Aires');
  });

  it.each(['2027-02-30', '2027-13-01', '05-03-2027', '2027-3-5', 'today', '2027-03-05T00:00:00Z'])(
    'refuses the date %s',
    (date) => {
      expect(overviewQuerySchema.safeParse({ date }).success).toBe(false);
    },
  );

  it('accepts 29 February only in a leap year', () => {
    expect(overviewQuerySchema.safeParse({ date: '2028-02-29' }).success).toBe(true);
    expect(overviewQuerySchema.safeParse({ date: '2027-02-29' }).success).toBe(false);
  });

  // An offset such as +05:30 would be read by PostgreSQL with the sign reversed (as a POSIX zone), so
  // it must never get through as "Asia/Kolkata's offset".
  it.each(['+05:30', '-08:00', 'UTC+5', 'Mars/Phobos', 'Asia/', '/Asia/Kolkata', 'Asia//Kolkata', 'IST IST', "Asia/Kolkata'; drop table orders"])(
    'refuses the zone %s',
    (tz) => {
      expect(overviewQuerySchema.safeParse({ tz }).success).toBe(false);
    },
  );
});
