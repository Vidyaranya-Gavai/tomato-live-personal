import type { RiderStatus } from '../generated/prisma/enums.js';
import type { RiderPosition } from '../location/location.store.js';

// What the rider app and the admin map show about a rider. The counts and the status come from
// PostgreSQL (what dispatch checks when it hands the rider an order); the position comes from
// Redis, where pings are kept.
export interface RiderStateJson {
  status: RiderStatus;
  capacity: number;
  active_load: number;
  reserved: number;
  // The last accepted ping, even an old one: a rider who went quiet keeps their last known spot.
  // Null when no ping is stored (never pinged, or nothing heard for a day).
  last_location: {
    lat: number;
    lng: number;
    heading: number | null;
    speed: number | null;
    accuracy: number | null;
  } | null;
  // When the server received that ping.
  last_seen_at: string | null;
}

export interface RiderRow {
  status: RiderStatus;
  capacity: number;
  activeLoad: number;
  reserved: number;
}

export function toRiderState(row: RiderRow, position: RiderPosition | null): RiderStateJson {
  return {
    status: row.status,
    capacity: row.capacity,
    active_load: row.activeLoad,
    reserved: row.reserved,
    last_location: position && {
      lat: position.lat,
      lng: position.lng,
      heading: position.heading ?? null,
      speed: position.speed ?? null,
      accuracy: position.accuracy ?? null,
    },
    last_seen_at: position ? new Date(position.updatedAtMs).toISOString() : null,
  };
}
