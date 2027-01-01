import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../auth/auth.decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { ApiErrorResponses } from '../common/swagger/api-error-responses.decorator.js';
import { BEARER_AUTH } from '../common/swagger/setup-swagger.js';
import { Role } from '../generated/prisma/enums.js';
import { LIMITS, RateLimit } from '../rate-limit/rate-limit.decorators.js';
import { MockPaymentsEnabledGuard } from './mock-payments-enabled.guard.js';
import { MockCheckoutService } from './mock-checkout.service.js';
import { mockCheckoutResultSchema } from './payments.responses.js';
import { type MockCheckoutBody, mockCheckoutSchema } from './payments.schemas.js';

@ApiTags('payments')
@ApiBearerAuth(BEARER_AUTH)
@Controller('payments')
export class MockCheckoutController {
  constructor(private readonly checkout: MockCheckoutService) {}

  @Post('mock-checkout')
  // Like the webhook: applies an event to an existing order, creates nothing, so 200.
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  @RateLimit(LIMITS.mockCheckout)
  @UseGuards(MockPaymentsEnabledGuard)
  @ApiOperation({
    summary: 'Pay for my order with the mock payment provider (demo only)',
    description:
      'Only exists when `MOCK_PAYMENTS_ENABLED=true`; otherwise it answers 404. The server plays the provider: it signs a ' +
      '`payment.succeeded` event for exactly the order total and processes it through the same signature check and handler as ' +
      '`POST /api/payments/webhook`, so the order becomes PAID and the restaurant can accept it. Safe to press twice: the second ' +
      'call answers `duplicate`. Only the customer who placed the order can pay for it; anyone else gets 404. A cancelled ' +
      'order is 409.',
  })
  @ApiOkResponse({ description: 'What happened to the payment', standardSchema: mockCheckoutResultSchema })
  @ApiErrorResponses(400, 401, 403, 404, 409, 429)
  pay(@CurrentUser() user: AuthUser, @Body({ schema: mockCheckoutSchema }) body: MockCheckoutBody) {
    return this.checkout.pay(user, body.order_id);
  }
}
