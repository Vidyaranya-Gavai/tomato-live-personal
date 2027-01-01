import type { RiderPosition } from '../location/location.store.js';
import { type RiderRow, toRiderState } from './rider-state.js';

const row: RiderRow = { status: 'ONLINE', capacity: 2, activeLoad: 1, reserved: 1 };
const position: RiderPosition = {
  lat: 18.52,
  lng: 73.85,
  heading: 90,
  speed: 4.5,
  accuracy: 8,
  updatedAtMs: Date.parse('2027-01-02T10:00:00.000Z'),
  recordedAtMs: Date.parse('2027-01-02T09:59:59.000Z'),
};

describe('toRiderState', () => {
  it('reads the counts and status from the row and the position from Redis', () => {
    expect(toRiderState(row, position)).toEqual({
      status: 'ONLINE',
      capacity: 2,
      active_load: 1,
      reserved: 1,
      last_location: { lat: 18.52, lng: 73.85, heading: 90, speed: 4.5, accuracy: 8 },
      last_seen_at: '2027-01-02T10:00:00.000Z',
    });
  });

  it('has no position and no last-seen time when nothing is stored', () => {
    const state = toRiderState({ ...row, status: 'OFFLINE' }, null);
    expect(state.status).toBe('OFFLINE');
    expect(state.last_location).toBeNull();
    expect(state.last_seen_at).toBeNull();
  });

  it('reports a field the last ping left out as null, never as missing', () => {
    const { heading: _h, speed: _s, accuracy: _a, ...bare } = position;
    const state = toRiderState(row, bare);
    expect(state.last_location).toEqual({ lat: 18.52, lng: 73.85, heading: null, speed: null, accuracy: null });
  });

  it('uses when the server received the ping, not when the device measured it', () => {
    expect(toRiderState(row, position).last_seen_at).toBe(new Date(position.updatedAtMs).toISOString());
  });

  it('keeps a zero (heading north, standing still) instead of turning it into null', () => {
    const state = toRiderState(row, { ...position, heading: 0, speed: 0, accuracy: 0 });
    expect(state.last_location).toMatchObject({ heading: 0, speed: 0, accuracy: 0 });
  });
});
