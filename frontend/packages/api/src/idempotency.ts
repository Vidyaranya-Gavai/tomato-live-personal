/**
 * A fresh key for the `Idempotency-Key` header. The backend accepts 1 to 255 printable ASCII
 * characters, and a UUID is 36 of them. Make one key per user intention (one press of "Place
 * order"), keep it while retrying that same request, and make a new one for the next intention.
 *
 * `crypto.randomUUID()` only exists in secure contexts (https or localhost). The rider app is
 * opened on a phone over plain http on a local network while developing, so when it is missing
 * this builds a version 4 UUID from `crypto.getRandomValues`, which works everywhere. It never
 * falls back to Math.random: a predictable key is worse than an error.
 */
export function newIdempotencyKey(): string {
  const random = globalThis.crypto as Crypto | undefined;

  if (typeof random?.randomUUID === 'function') return random.randomUUID();

  if (typeof random?.getRandomValues === 'function') {
    const bytes = random.getRandomValues(new Uint8Array(16));
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40; // version 4
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // variant 10xx
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join('-');
  }

  throw new Error('No secure random source is available to make an Idempotency-Key');
}
