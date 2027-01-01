import { createMenuItemSchema, listRestaurantsQuerySchema, updateMenuItemSchema, updateRestaurantSchema } from './restaurants.schemas.js';

// Query strings arrive as text: every value below is a string, as it is from the real parser.
describe('listRestaurantsQuerySchema', () => {
  it('needs nothing, and defaults the page size to 20', () => {
    expect(listRestaurantsQuerySchema.parse({})).toEqual({ limit: 20 });
  });

  it('reads a position as numbers', () => {
    expect(listRestaurantsQuerySchema.parse({ near_lat: '18.52', near_lng: '73.85', limit: '5' })).toEqual({
      near_lat: 18.52,
      near_lng: 73.85,
      limit: 5,
    });
  });

  it('treats an empty position as not given, not as 0,0', () => {
    expect(listRestaurantsQuerySchema.parse({ near_lat: '', near_lng: '' })).toEqual({ limit: 20 });
  });

  it('accepts 0 as a real coordinate', () => {
    const parsed = listRestaurantsQuerySchema.parse({ near_lat: '0', near_lng: '0' });
    expect(parsed).toMatchObject({ near_lat: 0, near_lng: 0 });
  });

  it('wants both coordinates or neither', () => {
    expect(listRestaurantsQuerySchema.safeParse({ near_lat: '18.5' }).success).toBe(false);
    expect(listRestaurantsQuerySchema.safeParse({ near_lng: '73.8' }).success).toBe(false);
    expect(listRestaurantsQuerySchema.safeParse({ near_lat: '18.5', near_lng: '' }).success).toBe(false);
  });

  it.each([
    ['latitude above 90', { near_lat: '91', near_lng: '0' }],
    ['latitude below -90', { near_lat: '-91', near_lng: '0' }],
    ['longitude above 180', { near_lat: '0', near_lng: '181' }],
    ['a word for a latitude', { near_lat: 'north', near_lng: '0' }],
    ['limit 0', { limit: '0' }],
    ['limit above 50', { limit: '51' }],
    ['a fractional limit', { limit: '2.5' }],
    ['an empty cursor', { cursor: '' }],
    ['a huge cursor', { cursor: 'x'.repeat(501) }],
  ])('refuses %s', (_name, query) => {
    expect(listRestaurantsQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe('updateRestaurantSchema', () => {
  it('takes any one field', () => {
    expect(updateRestaurantSchema.parse({ is_open: false })).toEqual({ is_open: false });
    expect(updateRestaurantSchema.parse({ name: '  Spice Hub  ' })).toEqual({ name: 'Spice Hub' });
    expect(updateRestaurantSchema.parse({ avg_prep_min: 25 })).toEqual({ avg_prep_min: 25 });
  });

  it('refuses an empty body, since there would be nothing to change', () => {
    expect(updateRestaurantSchema.safeParse({}).success).toBe(false);
  });

  it.each([
    ['a blank name', { name: '   ' }],
    ['a prep time of 0', { avg_prep_min: 0 }],
    ['a prep time above 180', { avg_prep_min: 181 }],
    ['a fractional prep time', { avg_prep_min: 12.5 }],
    ['"false" as text', { is_open: 'false' }],
  ])('refuses %s', (_name, body) => {
    expect(updateRestaurantSchema.safeParse(body).success).toBe(false);
  });

  it('drops fields it does not know, so an owner cannot move the restaurant or change the owner', () => {
    expect(updateRestaurantSchema.parse({ is_open: true, owner_user_id: 'x', lat: 1 })).toEqual({ is_open: true });
  });
});

describe('createMenuItemSchema', () => {
  it('fills in the defaults: no description, available, and no position', () => {
    expect(createMenuItemSchema.parse({ name: 'Naan', price: 30 })).toEqual({ name: 'Naan', description: '', price: 30, is_available: true });
  });

  it('accepts a price with paise, and a free item', () => {
    expect(createMenuItemSchema.parse({ name: 'Tea', price: 12.5 }).price).toBe(12.5);
    expect(createMenuItemSchema.parse({ name: 'Water', price: 0 }).price).toBe(0);
    expect(createMenuItemSchema.parse({ name: 'Tea', price: 0.1 }).price).toBe(0.1);
    // 1.15 * 100 is 114.99999999999999 in floating point: still a valid price of 1 rupee 15 paise.
    expect(createMenuItemSchema.parse({ name: 'Tea', price: 1.15 }).price).toBe(1.15);
  });

  it.each([
    ['a price with three decimals', { name: 'Tea', price: 19.999 }],
    ['a negative price', { name: 'Tea', price: -1 }],
    ['a price above 100000', { name: 'Tea', price: 100_001 }],
    ['a price as text', { name: 'Tea', price: '12' }],
    ['no price', { name: 'Tea' }],
    ['no name', { price: 10 }],
    ['a blank name', { name: '  ', price: 10 }],
    ['a name above 200 characters', { name: 'x'.repeat(201), price: 10 }],
    ['a description above 1000 characters', { name: 'Tea', price: 10, description: 'x'.repeat(1001) }],
    ['a negative position', { name: 'Tea', price: 10, sort_order: -1 }],
    ['a fractional position', { name: 'Tea', price: 10, sort_order: 1.5 }],
  ])('refuses %s', (_name, body) => {
    expect(createMenuItemSchema.safeParse(body).success).toBe(false);
  });

  it('never accepts NaN or Infinity as a price', () => {
    expect(createMenuItemSchema.safeParse({ name: 'Tea', price: Number.NaN }).success).toBe(false);
    expect(createMenuItemSchema.safeParse({ name: 'Tea', price: Number.POSITIVE_INFINITY }).success).toBe(false);
  });
});

describe('updateMenuItemSchema', () => {
  it('takes any one field', () => {
    expect(updateMenuItemSchema.parse({ is_available: false })).toEqual({ is_available: false });
    expect(updateMenuItemSchema.parse({ price: 99.5 })).toEqual({ price: 99.5 });
  });

  it('does not bring back the create defaults when a field is left out', () => {
    // A PATCH that sends only the price must not reset the description to '' or re-enable the item.
    expect(updateMenuItemSchema.parse({ price: 10 })).toEqual({ price: 10 });
  });

  it('refuses an empty body', () => {
    expect(updateMenuItemSchema.safeParse({}).success).toBe(false);
  });

  it('applies the same price rules as creating', () => {
    expect(updateMenuItemSchema.safeParse({ price: 19.999 }).success).toBe(false);
    expect(updateMenuItemSchema.safeParse({ price: -5 }).success).toBe(false);
  });
});
