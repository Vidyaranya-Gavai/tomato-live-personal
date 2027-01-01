import type { Order, OrderEvent } from '../generated/prisma/client.js';
import { toOrderEventJson, toOrderListItemJson } from './order.mapper.js';

const event = (overrides: Partial<OrderEvent & { actor: { role: 'RIDER' } | null }> = {}): OrderEvent & { actor: { role: 'RIDER' } | null } => ({
  id: 7,
  orderId: 'o1',
  type: 'OFFER_CREATED',
  fromStatus: null,
  toStatus: null,
  actorId: null,
  payload: { offer_id: 'f1', rider_id: 'r1', distance_m: 840 },
  createdAt: new Date('2027-01-01T10:00:00.123Z'),
  actor: null,
  ...overrides,
});

describe('toOrderEventJson', () => {
  it('gives the details to an admin', () => {
    expect(toOrderEventJson(event(), true).payload).toEqual({ offer_id: 'f1', rider_id: 'r1', distance_m: 840 });
  });

  it('keeps the details from everyone else, so a customer cannot learn which riders were approached', () => {
    const shown = toOrderEventJson(event(), false);
    expect(shown.payload).toBeNull();
    expect(JSON.stringify(shown)).not.toContain('r1');
  });

  it('says who acted by role, and null for the system', () => {
    expect(toOrderEventJson(event({ actorId: 'r1', actor: { role: 'RIDER' } }), false).actor_role).toBe('RIDER');
    expect(toOrderEventJson(event(), false).actor_role).toBeNull();
  });

  it('never exposes the actor id', () => {
    expect(Object.keys(toOrderEventJson(event({ actorId: 'r1' }), true)).sort()).toEqual([
      'actor_role',
      'created_at',
      'from_status',
      'id',
      'payload',
      'to_status',
      'type',
    ]);
  });

  it('writes the time as ISO, with milliseconds', () => {
    expect(toOrderEventJson(event(), false).created_at).toBe('2027-01-01T10:00:00.123Z');
  });

  it('gives null, not undefined, for an event without details', () => {
    expect(toOrderEventJson(event({ payload: null }), true).payload).toBeNull();
  });
});

describe('toOrderListItemJson', () => {
  it('is the order as usual plus the restaurant name', () => {
    const order = {
      id: 'o1',
      status: 'PLACED',
      paymentStatus: 'PENDING',
      total: { toString: () => '310.50' },
      restaurantId: 'r1',
      customerId: 'c1',
      riderId: null,
      items: [{ name: 'Naan', quantity: 1, price: 30 }],
      pickupLat: 1,
      pickupLng: 2,
      dropoffLat: 3,
      dropoffLng: 4,
      etaSeconds: null,
      cancelReason: null,
      createdAt: new Date('2027-01-01T10:00:00.000Z'),
      acceptedAt: null,
      readyAt: null,
      pickedUpAt: null,
      deliveredAt: null,
      cancelledAt: null,
      restaurant: { name: 'Spice Hub' },
    } as unknown as Order & { restaurant: { name: string } };

    const json = toOrderListItemJson(order);
    expect(json).toMatchObject({ id: 'o1', total: 310.5, restaurant_name: 'Spice Hub', restaurant_id: 'r1' });
    expect('restaurant' in json).toBe(false);
  });
});
