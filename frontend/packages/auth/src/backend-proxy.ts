import { NextResponse } from 'next/server';
import {
  backendFailure,
  clearSessionCookie,
  clientIp,
  errorResponse,
  fetchBackend,
  isCrossSiteWrite,
  readBody,
  readCookie,
  requestIdFrom,
  type AuthContext,
} from './http';

const MAX_BODY_BYTES = 1024 * 1024;

// Only these headers of the browser's request go to the backend. Everything else is dropped, and
// that is the point: no cookies, no `Authorization` the browser made up, no `X-BFF-Secret` or
// `X-Client-IP` it wrote itself. The ones the backend must trust are added below, never copied.
const FORWARDED_REQUEST_HEADERS = ['content-type', 'idempotency-key', 'accept', 'last-event-id'];

// Only these headers of the backend's answer go back to the browser. The body is sent on as it
// arrives, so `content-length`, `content-encoding` and `transfer-encoding` are the proxy's business.
const RETURNED_RESPONSE_HEADERS = [
  'content-type',
  'cache-control',
  'x-request-id',
  'retry-after',
  'idempotent-replayed',
];

// Routes a browser must never reach through the proxy, whatever it sends: the payment webhook is
// called by the payment provider (signed with a secret that only the backend has), and the eval
// routes are a testing hook.
const BLOCKED_PREFIXES = [
  ['api', 'payments', 'webhook'],
  ['api', 'eval'],
];

type RouteContext = { params: Promise<{ path?: string[] }> };

/**
 * The route handler behind `app/api/backend/[...path]/route.ts`. It forwards
 * `/api/backend/<path>` to `<BACKEND_URL>/<path>`, so a browser asks for `/api/backend/api/orders`
 * to reach the backend's `/api/orders`. It adds the bearer token from the cookie, and
 * streams the answer back unchanged (live tracking depends on that).
 */
export function createBackendProxy(ctx: AuthContext) {
  const { identity } = ctx;

  async function forward(request: Request, { params }: RouteContext): Promise<NextResponse> {
    const requestId = requestIdFrom(request.headers);
    if (isCrossSiteWrite(request)) {
      return errorResponse(403, 'FORBIDDEN', 'This request must be sent from this app.', requestId);
    }

    const env = ctx.env();
    const { path = [] } = await params;
    const url = upstreamUrl(env.backendUrl, path, new URL(request.url).search);
    if (!url || isBlocked(path)) {
      return errorResponse(404, 'NOT_FOUND', 'There is nothing at this address.', requestId);
    }

    const method = request.method.toUpperCase();
    let body: Uint8Array | undefined;
    if (method !== 'GET' && method !== 'HEAD') {
      const read = await readBody(request, MAX_BODY_BYTES);
      if (read === 'too-large') {
        return errorResponse(413, 'PAYLOAD_TOO_LARGE', 'That request is too large.', requestId);
      }
      body = read.byteLength > 0 ? read : undefined;
    }

    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set('x-request-id', requestId);
    const token = readCookie(request.headers.get('cookie'), identity.cookieName);
    if (token) headers.set('authorization', `Bearer ${token}`);
    if (env.sharedSecret) {
      headers.set('x-bff-secret', env.sharedSecret);
      const ip = clientIp(request.headers, env.trustForwardedFor);
      if (ip) headers.set('x-client-ip', ip);
    }

    let upstream: Response;
    try {
      upstream = await fetchBackend(ctx, url, {
        method,
        headers,
        ...(body ? { body } : {}),
        clientSignal: request.signal,
      });
    } catch (error) {
      return backendFailure(error, requestId);
    }

    const returned = new Headers();
    for (const name of RETURNED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) returned.set(name, value);
    }
    if (!returned.has('x-request-id')) returned.set('x-request-id', requestId);
    if (upstream.headers.get('content-type')?.startsWith('text/event-stream')) {
      // A live stream: nothing may hold it back or keep a copy of it.
      returned.set('cache-control', 'no-cache, no-transform');
      returned.set('x-accel-buffering', 'no');
    } else if (!returned.has('cache-control')) {
      returned.set('cache-control', 'no-store');
    }

    const noBody = upstream.status === 204 || upstream.status === 304 || method === 'HEAD';
    const response = new NextResponse(noBody ? null : upstream.body, {
      status: upstream.status,
      headers: returned,
    });
    // The backend refused the token (expired, or the user is gone): drop the cookie that carries it.
    if (upstream.status === 401) clearSessionCookie(response, identity, env.secureCookie);
    return response;
  }

  return { GET: forward, POST: forward, PUT: forward, PATCH: forward, DELETE: forward };
}

/**
 * `<backend>/<path>` for the segments the browser asked for, or null when they are not acceptable.
 * Each segment is encoded on its own, so whatever it contains stays inside its own path segment:
 * it cannot change the host, add a second path or climb out with `..`.
 */
export function upstreamUrl(backendUrl: string, segments: string[], search: string): URL | null {
  if (segments[0] !== 'api') return null;
  for (const segment of segments) {
    if (
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      /[/\\\u0000-\u001f]/.test(segment)
    ) {
      return null;
    }
  }
  const url = new URL(`${backendUrl}/${segments.map(encodeURIComponent).join('/')}${search}`);
  return url.origin === new URL(backendUrl).origin ? url : null;
}

// The backend's router ignores case (`/api/Payments/Webhook` reaches the webhook), so this does too.
function isBlocked(segments: string[]): boolean {
  return BLOCKED_PREFIXES.some((prefix) =>
    prefix.every((part, index) => segments[index]?.toLowerCase() === part),
  );
}
