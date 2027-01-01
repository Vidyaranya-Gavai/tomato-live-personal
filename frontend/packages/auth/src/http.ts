import { isIP } from 'node:net';
import { NextResponse } from 'next/server';
import { errorMessage, parseApiError, type ErrorCode } from '@tomato/api';
import type { AppIdentity } from './apps';
import type { ServerEnv } from './env';

/** What the handlers need from the outside. Tests replace `env` and `fetch`. */
export interface AuthContext {
  identity: AppIdentity;
  env: () => ServerEnv;
  fetch: typeof globalThis.fetch;
  /** How long to wait for the backend to start answering. A stream may run on after that. */
  timeoutMs: number;
}

// ---------------------------------------------------------------------------------------------
// Request ids

const REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

export function newRequestId(): string {
  return `req_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
}

/** The caller's own id when it is sane (so a trace spans both sides), else a new one. */
export function requestIdFrom(headers: Headers): string {
  const given = headers.get('x-request-id');
  return given && REQUEST_ID.test(given) ? given : newRequestId();
}

// ---------------------------------------------------------------------------------------------
// Errors in the backend's own shape, so the browser code has one shape to handle

export function errorResponse(
  status: number,
  code: ErrorCode,
  message: string,
  requestId: string,
  extraHeaders: Record<string, string> = {},
): NextResponse {
  return NextResponse.json(
    { error: { code, message, request_id: requestId } },
    {
      status,
      headers: { 'cache-control': 'no-store', 'x-request-id': requestId, ...extraHeaders },
    },
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isErrorEnvelope(value: unknown): boolean {
  return (
    isRecord(value) &&
    isRecord(value.error) &&
    typeof value.error.code === 'string' &&
    typeof value.error.message === 'string'
  );
}

const RELAYED_ERROR_HEADERS = ['x-request-id', 'retry-after'];

/**
 * Hands a failed backend answer on to the browser. The backend's own error body goes through
 * untouched (status, code, details, request id); anything else (a proxy's HTML page, an empty
 * body) becomes an error in the same shape, so screens never see a body they cannot read.
 */
export async function relayError(upstream: Response, requestId: string): Promise<NextResponse> {
  const text = await upstream.text().catch(() => '');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }

  if (isErrorEnvelope(body)) {
    const headers: Record<string, string> = { 'cache-control': 'no-store' };
    for (const name of RELAYED_ERROR_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers[name] = value;
    }
    return NextResponse.json(body, { status: upstream.status, headers });
  }

  const error = parseApiError(upstream.status, body, upstream.headers);
  return errorResponse(
    upstream.status,
    error.code,
    errorMessage(error.code),
    error.request_id ?? requestId,
    upstream.headers.get('retry-after')
      ? { 'retry-after': upstream.headers.get('retry-after')! }
      : {},
  );
}

// ---------------------------------------------------------------------------------------------
// Cookies

export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const equals = part.indexOf('=');
    if (equals < 0 || part.slice(0, equals).trim() !== name) continue;
    try {
      return decodeURIComponent(
        part
          .slice(equals + 1)
          .trim()
          .replace(/^"(.*)"$/, '$1'),
      );
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// The cookie is written as a plain Set-Cookie header, not with NextResponse.cookies: that API also
// copies the cookie into an internal `x-middleware-set-cookie` header, and a header is readable by
// the page's JavaScript, which would defeat httpOnly. The tests check no other header carries it.
function cookieHeader(
  identity: AppIdentity,
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  const parts = [
    `${identity.cookieName}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly', // not readable from JavaScript, so a script on the page cannot steal the token
    'SameSite=Lax',
  ];
  if (maxAgeSeconds === 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function setSessionCookie(
  response: Response,
  identity: AppIdentity,
  token: string,
  maxAgeSeconds: number,
  secure: boolean,
): void {
  response.headers.append('set-cookie', cookieHeader(identity, token, maxAgeSeconds, secure));
}

export function clearSessionCookie(
  response: Response,
  identity: AppIdentity,
  secure: boolean,
): void {
  response.headers.append('set-cookie', cookieHeader(identity, '', 0, secure));
}

// ---------------------------------------------------------------------------------------------
// Who is asking

/**
 * The visitor's address, for the backend's per-address limits (sign-in, registration). Behind
 * Vercel every request reaches the backend from Vercel's address, so without this all visitors
 * would share one limit. Only trusted where a proxy we control sets `X-Forwarded-For`: anywhere
 * else a visitor could write it themselves and dodge the limit.
 */
export function clientIp(headers: Headers, trustForwardedFor: boolean): string | null {
  if (!trustForwardedFor) return null;
  const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first && isIP(first) !== 0 ? first : null;
}

/**
 * A browser request that changes something must come from this app's own pages. `Sec-Fetch-Site`
 * is set by the browser and cannot be changed by a page: `same-origin` is us, `same-site` is
 * another port or subdomain of ours (a different app, or a page on a neighbouring host), and
 * `cross-site` is anyone. Requests without the header (curl, server to server) are not browsers.
 * SameSite=Lax on the cookie is the first defence; this is the second.
 */
export function isCrossSiteWrite(request: Request): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase())) return false;
  const site = request.headers.get('sec-fetch-site');
  return site === 'cross-site' || site === 'same-site';
}

// ---------------------------------------------------------------------------------------------
// Talking to the backend

export class BackendError extends Error {
  constructor(
    readonly kind: 'unreachable' | 'timeout' | 'aborted',
    message: string,
  ) {
    super(message);
    this.name = 'BackendError';
  }
}

/** The headers every call to the backend carries. The token and the secret are added here only. */
export function backendHeaders(options: {
  env: ServerEnv;
  request: Request;
  requestId: string;
  token?: string | undefined;
  json?: boolean;
}): Headers {
  const headers = new Headers({ accept: 'application/json', 'x-request-id': options.requestId });
  if (options.json) headers.set('content-type', 'application/json');
  if (options.token) headers.set('authorization', `Bearer ${options.token}`);
  if (options.env.sharedSecret) {
    headers.set('x-bff-secret', options.env.sharedSecret);
    const ip = clientIp(options.request.headers, options.env.trustForwardedFor);
    if (ip) headers.set('x-client-ip', ip);
  }
  return headers;
}

/**
 * Calls the backend and throws a `BackendError` when there is no answer. `clientSignal` is the
 * browser's request: when the visitor goes away, the call to the backend is cancelled too, which is
 * what ends a live-tracking stream. The timeout covers the wait for the first byte only.
 */
export async function fetchBackend(
  ctx: AuthContext,
  url: URL,
  init: {
    method: string;
    headers: Headers;
    body?: Uint8Array | string;
    clientSignal?: AbortSignal;
  },
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ctx.timeoutMs);

  const { clientSignal } = init;
  if (clientSignal?.aborted) controller.abort();
  else clientSignal?.addEventListener('abort', () => controller.abort(), { once: true });

  try {
    return await ctx.fetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body as BodyInit | undefined,
      redirect: 'manual', // never follow the backend to another address
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut) throw new BackendError('timeout', 'The backend did not answer in time');
    if (clientSignal?.aborted) throw new BackendError('aborted', 'The visitor went away');
    throw new BackendError(
      'unreachable',
      error instanceof Error ? error.message : 'The backend could not be reached',
    );
  } finally {
    clearTimeout(timer);
  }
}

/** The answer for a call that got no answer from the backend. */
export function backendFailure(error: unknown, requestId: string): NextResponse {
  if (error instanceof BackendError) {
    // Nobody is left to read it when the visitor has gone, so the status is only for the logs.
    if (error.kind === 'aborted') return new NextResponse(null, { status: 499 });
    console.error(`[@tomato/auth] the backend call failed (${error.kind}): ${error.message}`);
  } else {
    console.error('[@tomato/auth] unexpected error', error);
  }
  return errorResponse(
    503,
    'SERVICE_UNAVAILABLE',
    'The server could not reach the backend. Try again in a moment.',
    requestId,
  );
}

/** Reads a request body into memory, refusing one above `maxBytes` without reading the rest. */
export async function readBody(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array | 'too-large'> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return 'too-large';
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return 'too-large';
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
