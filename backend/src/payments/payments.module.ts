import { Module } from '@nestjs/common';
import { TrackingModule } from '../tracking/tracking.module.js';
import { MockCheckoutController } from './mock-checkout.controller.js';
import { MockCheckoutService } from './mock-checkout.service.js';
import { MockPaymentsEnabledGuard } from './mock-payments-enabled.guard.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { WebhookSignatureGuard } from './webhook-signature.guard.js';
import { WebhookSignatures } from './webhook-signatures.service.js';

@Module({
  imports: [TrackingModule],
  controllers: [PaymentsController, MockCheckoutController],
  providers: [PaymentsService, WebhookSignatureGuard, WebhookSignatures, MockCheckoutService, MockPaymentsEnabledGuard],
})
export class PaymentsModule {}
