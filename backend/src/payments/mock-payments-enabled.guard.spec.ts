import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { MockPaymentsEnabledGuard } from './mock-payments-enabled.guard.js';

const guard = (enabled: boolean) =>
  new MockPaymentsEnabledGuard({ get: () => enabled } as unknown as ConfigService<Env, true>);

describe('MockPaymentsEnabledGuard', () => {
  it('lets the request through when mock payments are on', () => {
    expect(guard(true).canActivate()).toBe(true);
  });

  it('answers 404, as if the route did not exist, when they are off', () => {
    expect(() => guard(false).canActivate()).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});
