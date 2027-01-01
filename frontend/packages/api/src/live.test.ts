import { describe, expect, it } from 'vitest';
import { createApiClient, unwrap } from './client';
import { ApiError } from './errors';

// These run only when API_LIVE_URL names a running backend, for example
//   API_LIVE_URL=http://127.0.0.1:3000 npm run test -w @tomato/api
// They send real requests with the real fetch, and only ones that change nothing: a bad login and a
// bad registration are refused before anything is saved.
const live = process.env.API_LIVE_URL;

describe.skipIf(!live)('against a running backend', () => {
  const api = createApiClient(live ?? 'http://127.0.0.1:3000');

  async function failure(call: Promise<unknown>): Promise<ApiError> {
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }

  it('answers the liveness route', async () => {
    const result = await api.GET('/health');
    expect(result.response.status).toBe(200);
  });

  it('refuses a request without a token with UNAUTHENTICATED and a request id', async () => {
    const error = await failure(unwrap(api.GET('/api/auth/me')));
    expect(error.code).toBe('UNAUTHENTICATED');
    expect(error.status).toBe(401);
    expect(error.request_id).toMatch(/^req_[0-9a-f]+$/);
  });

  it('refuses a wrong password with INVALID_CREDENTIALS', async () => {
    const error = await failure(
      unwrap(
        api.POST('/api/auth/login', {
          body: { email: 'nobody@example.com', password: 'not-the-password-1' },
        }),
      ),
    );
    expect(error.code).toBe('INVALID_CREDENTIALS');
    expect(error.status).toBe(401);
  });

  it('refuses a bad registration with VALIDATION_FAILED and the fields that are wrong', async () => {
    const error = await failure(
      unwrap(
        api.POST('/api/auth/register', {
          body: { role: 'CUSTOMER', name: 'N', email: 'not-an-email', password: 'x' },
        }),
      ),
    );
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.fieldErrors.map((f) => f.field)).toEqual(
      expect.arrayContaining(['email', 'password']),
    );
  });
});
