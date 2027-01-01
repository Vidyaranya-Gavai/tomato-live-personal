import { listOrdersQuerySchema } from './orders.schemas.js';

const ID = '3f2b8a52-6c1e-4a57-9d0e-1b7a5c0d9e11';

// Query strings arrive as text: every value below is a string, as it is from the real parser.
describe('listOrdersQuerySchema', () => {
  it('needs nothing, and defaults the page size to 20', () => {
    expect(listOrdersQuerySchema.parse({})).toEqual({ limit: 20 });
  });

  it('reads one status, or a comma-separated list, in any case', () => {
    expect(listOrdersQuerySchema.parse({ status: 'PLACED' }).status).toEqual(['PLACED']);
    expect(listOrdersQuerySchema.parse({ status: 'placed, Accepted ,READY' }).status).toEqual(['PLACED', 'ACCEPTED', 'READY']);
  });

  it('counts a status named twice once', () => {
    expect(listOrdersQuerySchema.parse({ status: 'PLACED,placed' }).status).toEqual(['PLACED']);
  });

  it('treats an empty status, restaurant or rider as not given', () => {
    expect(listOrdersQuerySchema.parse({ status: '', restaurant_id: '', rider_id: '' })).toEqual({ limit: 20 });
  });

  it('reads the ids and the paging', () => {
    expect(listOrdersQuerySchema.parse({ restaurant_id: ID, rider_id: ID, limit: '5', cursor: 'abc' })).toEqual({
      restaurant_id: ID,
      rider_id: ID,
      limit: 5,
      cursor: 'abc',
    });
  });

  it('refuses a word that is not a status, naming it and the field', () => {
    const result = listOrdersQuerySchema.safeParse({ status: 'PLACED,SHIPPED' });
    expect(result.success).toBe(false);
    const issue = result.error!.issues[0]!;
    expect(issue.path).toEqual(['status']);
    expect(issue.message).toContain('Unknown status: SHIPPED');
    expect(issue.message).toContain('DELIVERED');
  });

  it('refuses a status list with nothing in it', () => {
    expect(listOrdersQuerySchema.safeParse({ status: ',' }).success).toBe(false);
  });

  it.each([
    ['a restaurant_id that is not a uuid', { restaurant_id: 'nope' }],
    ['a rider_id that is not a uuid', { rider_id: '123' }],
    ['a limit of 0', { limit: '0' }],
    ['a limit of 51', { limit: '51' }],
    ['a fractional limit', { limit: '1.5' }],
    ['a huge cursor', { cursor: 'x'.repeat(501) }],
    ['a status given twice (a repeated query parameter)', { status: ['PLACED', 'READY'] }],
  ])('refuses %s', (_name, query) => {
    expect(listOrdersQuerySchema.safeParse(query).success).toBe(false);
  });
});
