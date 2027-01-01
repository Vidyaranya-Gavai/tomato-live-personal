import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { signWebhook, verifyWebhookSignature } from './webhook-signature.js';

// The webhook's shared secret and clock tolerance, in one place. The real webhook's guard checks
// signatures with `verify`, and the mock checkout plays the provider with `sign` and then checks what it
// signed with the same `verify`, so the two cannot drift apart.
@Injectable()
export class WebhookSignatures {
  constructor(private readonly config: ConfigService<Env, true>) {}

  // Throws 401 INVALID_SIGNATURE / WEBHOOK_TIMESTAMP_OUT_OF_RANGE unless `header` is a genuine, recent
  // signature of exactly these bytes.
  verify(header: string | undefined, rawBody: Buffer): void {
    verifyWebhookSignature({
      secret: this.config.get('PAYMENT_WEBHOOK_SECRET', { infer: true }),
      header,
      rawBody,
      nowSeconds: Math.floor(Date.now() / 1000),
      toleranceSeconds: this.config.get('WEBHOOK_TOLERANCE_SECONDS', { infer: true }),
    });
  }

  // The X-Signature header the provider would send with this body, stamped now.
  sign(rawBody: Buffer): string {
    return signWebhook(this.config.get('PAYMENT_WEBHOOK_SECRET', { infer: true }), rawBody, Math.floor(Date.now() / 1000));
  }
}
