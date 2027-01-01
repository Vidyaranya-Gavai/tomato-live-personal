import createClient, { type Client, type ClientOptions, type Middleware } from 'openapi-fetch';
import { ApiError, parseApiError } from './errors';
import type { paths } from './schema';

/** A typed client for every route in the backend's OpenAPI document. */
export type ApiClient = Client<paths>;

export interface ApiClientOptions {
  /** Headers sent with every request, for example `{ Authorization: 'Bearer ...' }`. */
  headers?: ClientOptions['headers'];
  /** A replacement for `fetch`, for tests or to pass Next's request-scoped options. */
  fetch?: ClientOptions['fetch'];
}

/**
 * `baseUrl` plus a path from the OpenAPI document is the request URL, and those paths already
 * start with `/api`. So on the server `baseUrl` is the backend's address (`BACKEND_URL`, no `/api`
 * on the end), and in the browser it is the app's own proxy (`/api/backend`).
 *
 * The client does not throw on an error status: every call gives back `{ data, error, response }`.
 * Pass the result to `unwrap()` to get the data or an `ApiError`. A request that never got an
 * answer (offline, DNS, the server down) does throw, as an `ApiError` with code `NETWORK_ERROR`.
 */
export function createApiClient(baseUrl: string, options: ApiClientOptions = {}): ApiClient {
  const client = createClient<paths>({ baseUrl, ...options });
  client.use(networkErrors);
  return client;
}

const networkErrors: Middleware = {
  onError({ error }) {
    // Returning nothing rethrows the original. An abort is the caller's own doing, not a failure.
    if (isAbort(error)) return;
    return new ApiError({
      code: 'NETWORK_ERROR',
      message: error instanceof Error ? error.message : 'Network request failed',
      status: 0,
    });
  },
};

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

type CallResult = { data?: unknown; error?: unknown; response: Response };

/** The data of the success branch of a call's result. `undefined` for a 204. */
type DataOf<R> = R extends { data: infer D; error?: never } ? D : never;

/**
 * Turns a call's result into its data, or throws an `ApiError` for an error status. It accepts the
 * promise straight from the client:
 *
 *   const order = await unwrap(api.GET('/api/orders/{id}', { params: { path: { id } } }));
 */
export async function unwrap<R extends CallResult>(call: PromiseLike<R> | R): Promise<DataOf<R>> {
  const result = await call;
  if (!result.response.ok) {
    throw parseApiError(result.response.status, result.error, result.response.headers);
  }
  return result.data as DataOf<R>;
}
