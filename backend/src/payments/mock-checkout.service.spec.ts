import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { Env } from '../config/env.schema.js';
import type { PrismaService } from '../db/prisma.service.js';
import { MockCheckoutService } from './mock-checkout.service.js';
import type { PaymentsService, WebhookResult } from './payments.service.js';
import { WebhookSignatures } from './webhook-signatures.service.js';

const SECRET = 'whsec_aiopen_r2_test';
const ORDER = '3f2b8a52-6c1e-4a57-9d0e-1b7a5c0d9e11';
const USER = { id: 'c1', role: 'CUSTOMER' as const };

function setup(options: { order?: object | null; handle?: WebhookResult; paymentStatus?: 'PENDING' | 'PAID' } = {}) {
  const findFirst = vi.fn().mockResolvedValue(
    options.order === undefined ? { id: ORDER, total: { toString: () => '310.50' }, status: 'PLACED' } : options.order,
  );
  const findUniqueOrThrow = vi.fn().mockResolvedValue({ paymentStatus: options.paymentStatus ?? 'PAID' });
  const prisma = { order: { findFirst, findUniqueOrThrow } } as unknown as PrismaService;

  const handleEvent = vi.fn().mockResolvedValue(options.handle ?? { status: 'processed' });
  const payments = { handleEvent } as unknown as PaymentsService;

  const config = { get: (key: string) => ({ PAYMENT_WEBHOOK_SECRET: SECRET, WEBHOOK_TOLERANCE_SECONDS: 300 })[key] } as unknown as ConfigService<Env, true>;
  const signatures = new WebhookSignatures(config);
  const verify = vi.spyOn(signatures, 'verify');

  return { service: new MockCheckoutService(prisma, signatures, payments), findFirst, handleEvent, verify, signatures };
}

describe('MockCheckoutService', () => {
  it('looks for the order among the caller\'s own, so someone else\'s order is a 404 like a missing one', async () => {
    const { service, findFirst, handleEvent } = setup({ order: null });
    await expect(service.pay(USER, ORDER)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(findFirst.mock.calls[0]![0].where).toEqual({ id: ORDER, customerId: 'c1' });
    expect(handleEvent).not.toHaveBeenCalled();
  });

  it('refuses to pay for a cancelled order', async () => {
    const { service, handleEvent } = setup({ order: { id: ORDER, total: 100, status: 'CANCELLED' } });
    await expect(service.pay(USER, ORDER)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(handleEvent).not.toHaveBeenCalled();
  });

  it('hands the handler a payment.succeeded event for exactly the order total, with one event id per order', async () => {
    const { service, handleEvent } = setup();
    await service.pay(USER, ORDER);
    expect(handleEvent).toHaveBeenCalledWith({
      id: `evt_mock_${ORDER}`,
      type: 'payment.succeeded',
      data: { order_id: ORDER, amount: 310.5 },
    });
  });

  it('checks the signature of the exact bytes it signed, before anything is applied', async () => {
    const { service, verify, handleEvent } = setup();
    await service.pay(USER, ORDER);

    expect(verify).toHaveBeenCalledTimes(1);
    const [header, rawBody] = verify.mock.calls[0]!;
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    // Those bytes are the event the handler received.
    expect(JSON.parse(rawBody.toString())).toEqual(handleEvent.mock.calls[0]![0]);
    expect(verify.mock.invocationCallOrder[0]!).toBeLessThan(handleEvent.mock.invocationCallOrder[0]!);
  });

  it('applies nothing when the signature check fails', async () => {
    const { service, verify, handleEvent } = setup();
    verify.mockImplementation(() => {
      throw Object.assign(new Error('bad'), { code: 'INVALID_SIGNATURE' });
    });
    await expect(service.pay(USER, ORDER)).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
    expect(handleEvent).not.toHaveBeenCalled();
  });

  it('reports a processed payment with the order now PAID', async () => {
    const { service } = setup({ handle: { status: 'processed' }, paymentStatus: 'PAID' });
    expect(await service.pay(USER, ORDER)).toEqual({ result: 'processed', payment_status: 'PAID' });
  });

  it('reports a repeat as a duplicate', async () => {
    const { service } = setup({ handle: { status: 'duplicate' } });
    expect(await service.pay(USER, ORDER)).toEqual({ result: 'duplicate', payment_status: 'PAID' });
  });

  it('passes on why a payment was ignored', async () => {
    const { service } = setup({ handle: { status: 'ignored', reason: 'ALREADY_PAID' } });
    expect(await service.pay(USER, ORDER)).toEqual({ result: 'ignored', reason: 'ALREADY_PAID', payment_status: 'PAID' });
  });
});
