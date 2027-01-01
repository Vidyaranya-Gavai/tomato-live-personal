import { Injectable } from '@nestjs/common';
import { type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  normalizeIp,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { AppException } from '../common/errors/app.exception.js';
import type { AuthedRequest } from '../auth/auth.types.js';
import type { Env } from '../config/env.schema.js';
import { callerIp } from './client-ip.js';

// Who a request counts against: the signed-in user, otherwise the client IP.
// This guard runs after the auth guards, so `request.user` is already set.
// An IPv6 client is counted as its whole /64 network, so rotating through the addresses
// of one connection does not escape the limit.
// Behind the frontends' proxy the IP is the visitor's, not the proxy's (see callerIp).
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly config: ConfigService<Env, true>,
  ) {
    super(options, storageService, reflector);
  }

  protected override async getTracker(request: Record<string, unknown>): Promise<string> {
    const user = (request as unknown as AuthedRequest).user;
    if (user) return `user:${user.id}`;
    const ip = callerIp(
      request as unknown as Parameters<typeof callerIp>[0],
      this.config.get('BFF_SHARED_SECRET', { infer: true }),
    );
    return `ip:${normalizeIp(ip, this.ipv6SubnetPrefix)}`;
  }

  // The same error shape as everywhere else, plus how long to wait.
  // (The Retry-After header has already been set by the time this runs.)
  protected override async throwThrottlingException(
    _context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new AppException('RATE_LIMITED', `Too many requests. Try again in ${detail.timeToBlockExpire} seconds`, {
      retry_after_seconds: detail.timeToBlockExpire,
      limit: detail.limit,
      window_seconds: Math.ceil(detail.ttl / 1000),
    });
  }
}
