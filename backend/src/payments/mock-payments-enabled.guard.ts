import { type CanActivate, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../common/errors/app.exception.js';
import type { Env } from '../config/env.schema.js';

// Mock checkout lets a customer mark their own order paid without paying, so it exists only while
// MOCK_PAYMENTS_ENABLED is on (a demo or a staging environment). When it is off it answers exactly
// like a route that was never registered.
@Injectable()
export class MockPaymentsEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(): boolean {
    if (!this.config.get('MOCK_PAYMENTS_ENABLED', { infer: true })) {
      throw new AppException('NOT_FOUND', 'Cannot POST /api/payments/mock-checkout');
    }
    return true;
  }
}
