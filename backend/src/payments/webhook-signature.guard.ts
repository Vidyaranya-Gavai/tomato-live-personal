import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { AppException } from '../common/errors/app.exception.js';
import { WebhookSignatures } from './webhook-signatures.service.js';

// Runs before the body is validated or used: nothing in an unsigned or forged
// request is trusted, not even its shape. (Malformed JSON is rejected earlier still,
// by the body parser.)
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(private readonly signatures: WebhookSignatures) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RawBodyRequest<Request>>();

    // The signature covers the exact bytes the provider sent. NestFactory.create must
    // be called with { rawBody: true } to keep them.
    if (!request.rawBody) {
      throw new AppException('BAD_REQUEST', 'Expected a JSON request body');
    }

    this.signatures.verify(request.header('x-signature'), request.rawBody);
    return true;
  }
}
