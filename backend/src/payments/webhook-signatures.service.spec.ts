import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { Env } from '../config/env.schema.js';
import { WebhookSignatures } from './webhook-signatures.service.js';

const config = (secret = 'whsec_aiopen_r2_test') =>
  ({ get: (key: string) => ({ PAYMENT_WEBHOOK_SECRET: secret, WEBHOOK_TOLERANCE_SECONDS: 300 })[key] }) as unknown as ConfigService<Env, true>;

const BODY = Buffer.from('{"id":"evt_1","type":"payment.succeeded","data":{"order_id":"o1","amount":620}}');

const codeOf = (fn: () => void): string | undefined => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

describe('WebhookSignatures', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('verifies what it signed', () => {
    const signatures = new WebhookSignatures(config());
    expect(codeOf(() => signatures.verify(signatures.sign(BODY), BODY))).toBeUndefined();
  });

  it('stamps the signature with the current time, in the provider\'s format', () => {
    const header = new WebhookSignatures(config()).sign(BODY);
    expect(header).toMatch(new RegExp(`^t=${Date.parse('2027-01-01T10:00:00Z') / 1000},v1=[0-9a-f]{64}$`));
  });

  it('refuses a body that was changed after signing', () => {
    const signatures = new WebhookSignatures(config());
    const header = signatures.sign(BODY);
    const tampered = Buffer.from(BODY.toString().replace('620', '1'));
    expect(codeOf(() => signatures.verify(header, tampered))).toBe('INVALID_SIGNATURE');
  });

  it('refuses a signature made with another secret', () => {
    const header = new WebhookSignatures(config('someone-elses-secret')).sign(BODY);
    expect(codeOf(() => new WebhookSignatures(config()).verify(header, BODY))).toBe('INVALID_SIGNATURE');
  });

  it('refuses a missing header', () => {
    expect(codeOf(() => new WebhookSignatures(config()).verify(undefined, BODY))).toBe('INVALID_SIGNATURE');
  });

  it('refuses a genuine signature once it is older than the tolerance', () => {
    const signatures = new WebhookSignatures(config());
    const header = signatures.sign(BODY);
    vi.setSystemTime(new Date('2027-01-01T10:05:01Z')); // 301 s later
    expect(codeOf(() => signatures.verify(header, BODY))).toBe('WEBHOOK_TIMESTAMP_OUT_OF_RANGE');
  });

  it('accepts it right up to the tolerance', () => {
    const signatures = new WebhookSignatures(config());
    const header = signatures.sign(BODY);
    vi.setSystemTime(new Date('2027-01-01T10:05:00Z')); // exactly 300 s later
    expect(codeOf(() => signatures.verify(header, BODY))).toBeUndefined();
  });
});
