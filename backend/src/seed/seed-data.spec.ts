import { haversineMeters } from '../common/geo.js';
import { CUSTOMERS, PUNE, RESTAURANTS, RIDERS } from './seed-data.js';

describe('seed data', () => {
  it('has 6 restaurants, 3 customers and 6 riders', () => {
    expect(RESTAURANTS).toHaveLength(6);
    expect(CUSTOMERS).toHaveLength(3);
    expect(RIDERS).toHaveLength(6);
  });

  it('gives each restaurant 6 to 10 menu items', () => {
    for (const restaurant of RESTAURANTS) {
      expect(restaurant.menu.length, restaurant.name).toBeGreaterThanOrEqual(6);
      expect(restaurant.menu.length, restaurant.name).toBeLessThanOrEqual(10);
    }
  });

  // The seed finds an item by its name to know it is already there, so a repeated name would be added twice.
  it('never repeats a menu item name within a restaurant', () => {
    for (const restaurant of RESTAURANTS) {
      const names = restaurant.menu.map((item) => item.name);
      expect(new Set(names).size, restaurant.name).toBe(names.length);
    }
  });

  it('prices every item in rupees with at most two decimals, above zero and below a sane ceiling', () => {
    for (const restaurant of RESTAURANTS) {
      for (const item of restaurant.menu) {
        expect(item.price, item.name).toBeGreaterThan(0);
        expect(item.price, item.name).toBeLessThan(2000);
        expect(Math.round(item.price * 100) / 100, item.name).toBe(item.price);
        expect(item.name.trim(), item.name).toBe(item.name);
        expect(item.description.length, item.name).toBeGreaterThan(0);
      }
    }
  });

  it('keeps restaurant names and owners apart', () => {
    const names = RESTAURANTS.map((r) => r.name);
    const owners = RESTAURANTS.map((r) => r.owner);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(owners).size).toBe(owners.length);
  });

  it('puts every restaurant and customer in Pune, close enough that dispatch’s rings (3, 5, 8 km) can serve them', () => {
    for (const place of [...RESTAURANTS, ...CUSTOMERS]) {
      expect(haversineMeters(PUNE, { lat: place.lat!, lng: place.lng! }), place.name).toBeLessThan(6000);
    }
  });

  it('gives every customer a default drop-off, so an order can be placed with no address', () => {
    for (const customer of CUSTOMERS) {
      expect(customer.lat).toBeTypeOf('number');
      expect(customer.lng).toBeTypeOf('number');
    }
  });

  it('uses a different name for every person', () => {
    const names = [...RESTAURANTS.map((r) => r.owner), ...CUSTOMERS.map((c) => c.name), ...RIDERS.map((r) => r.name)];
    expect(new Set(names).size).toBe(names.length);
  });
});
