import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types.js';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../db/prisma.service.js';
import type { PaymentStatus } from '../generated/prisma/enums.js';
import { webhookEventSchema } from './payments.schemas.js';
import { PaymentsService, type WebhookResult } from './payments.service.js';
import { WebhookSignatures } from './webhook-signatures.service.js';

export interface MockCheckoutResult {
  result: WebhookResult['status'];
  // Why a payment was ignored (for example ALREADY_PAID).
  reason?: WebhookResult['reason'];
  // The order's payment status once this call is done.
  payment_status: PaymentStatus;
}

// Pays for an order with the mock provider, for demos and for the frontends, which have no real provider
// to send a webhook. It plays the provider: builds the payment.succeeded event for exactly what the order
// costs, signs it with the shared secret, and then hands it to the same signature check and the same event
// handler the real webhook uses. Nothing about payment is shortcut, so what a demo shows is what the real
// webhook would do.
@Injectable()
export class MockCheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signatures: WebhookSignatures,
    private readonly payments: PaymentsService,
  ) {}

  async pay(user: AuthUser, orderId: string): Promise<MockCheckoutResult> {
    // Someone else's order and an order that does not exist are the same 404.
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId: user.id },
      select: { id: true, total: true, status: true },
    });
    if (!order) throw new AppException('NOT_FOUND', 'Order not found');
    if (order.status === 'CANCELLED') {
      throw new AppException('CONFLICT', 'This order was cancelled, so it cannot be paid for', { order_id: order.id });
    }

    // One event id per order, so pressing the button twice is the provider delivering one event twice:
    // the second is answered "duplicate" and changes nothing.
    const rawBody = Buffer.from(
      JSON.stringify({
        id: `evt_mock_${order.id}`,
        type: 'payment.succeeded',
        data: { order_id: order.id, amount: Number(order.total) },
      }),
    );
    const header = this.signatures.sign(rawBody);

    // From here it is the real webhook's path: the signature is checked over the exact bytes, the body is
    // parsed as the webhook's envelope, and the event is applied by the same handler.
    this.signatures.verify(header, rawBody);
    const event = webhookEventSchema.parse(JSON.parse(rawBody.toString('utf8')));
    const outcome = await this.payments.handleEvent(event);

    const current = await this.prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { paymentStatus: true } });
    return {
      result: outcome.status,
      ...(outcome.reason && { reason: outcome.reason }),
      payment_status: current.paymentStatus,
    };
  }
}
