import { NextResponse } from 'next/server';
import { isRole, type User } from './apps';
import {
  backendFailure,
  backendHeaders,
  clearSessionCookie,
  errorResponse,
  fetchBackend,
  isCrossSiteWrite,
  isRecord,
  readBody,
  readCookie,
  relayError,
  requestIdFrom,
  setSessionCookie,
  type AuthContext,
} from './http';

const MAX_BODY_BYTES = 64 * 1024;

/**
 * The four handlers behind `/api/session` and `/api/session/register`. The browser only ever sees
 * the user: the token goes into an httpOnly cookie and nowhere else.
 */
export function createSessionHandlers(ctx: AuthContext) {
  const { identity } = ctx;

  /** POST /api/session: body { email, password } */
  async function signIn(request: Request): Promise<NextResponse> {
    return signInThrough(request, '/api/auth/login', 200, (body) => body);
  }

  /** POST /api/session/register: the role is this app's, whatever the body says. */
  async function register(request: Request): Promise<NextResponse> {
    if (!identity.canRegister) {
      return errorResponse(
        404,
        'NOT_FOUND',
        'Accounts cannot be created here.',
        requestIdFrom(request.headers),
      );
    }
    return signInThrough(request, '/api/auth/register', 201, (body) => ({
      ...body,
      role: identity.role,
    }));
  }

  async function signInThrough(
    request: Request,
    path: string,
    successStatus: number,
    shape: (body: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<NextResponse> {
    const requestId = requestIdFrom(request.headers);
    if (isCrossSiteWrite(request)) return crossSite(requestId);

    const body = await readJsonObject(request);
    if (body === null) return badBody(requestId);

    const env = ctx.env();
    let upstream: Response;
    try {
      upstream = await fetchBackend(ctx, new URL(path, env.backendUrl), {
        method: 'POST',
        headers: backendHeaders({ env, request, requestId, json: true }),
        body: JSON.stringify(shape(body)),
        clientSignal: request.signal,
      });
    } catch (error) {
      return backendFailure(error, requestId);
    }

    if (!upstream.ok) return relayError(upstream, requestId);

    const result = parseLoginResult(await upstream.json().catch(() => null));
    if (!result) return unexpectedAnswer(requestId);

    const response = NextResponse.json(
      { user: result.user },
      {
        status: successStatus,
        headers: { 'cache-control': 'no-store', 'x-request-id': requestId },
      },
    );
    setSessionCookie(response, identity, result.token, result.maxAge, env.secureCookie);
    return response;
  }

  /** GET /api/session: the signed-in user, asked of the backend so it is never stale. */
  async function current(request: Request): Promise<NextResponse> {
    const requestId = requestIdFrom(request.headers);
    const token = readCookie(request.headers.get('cookie'), identity.cookieName);
    if (!token) {
      return errorResponse(401, 'UNAUTHENTICATED', 'You are not signed in.', requestId);
    }

    const env = ctx.env();
    let upstream: Response;
    try {
      upstream = await fetchBackend(ctx, new URL('/api/auth/me', env.backendUrl), {
        method: 'GET',
        headers: backendHeaders({ env, request, requestId, token }),
        clientSignal: request.signal,
      });
    } catch (error) {
      return backendFailure(error, requestId);
    }

    if (!upstream.ok) {
      const relayed = await relayError(upstream, requestId);
      // The backend refused the token (expired, or the user is gone): the cookie is useless now.
      if (upstream.status === 401) clearSessionCookie(relayed, identity, env.secureCookie);
      return relayed;
    }

    const user = parseUser(await upstream.json().catch(() => null));
    if (!user) return unexpectedAnswer(requestId);
    return NextResponse.json(
      { user },
      { headers: { 'cache-control': 'no-store', 'x-request-id': requestId } },
    );
  }

  /** DELETE /api/session: forget the cookie. The token itself stays valid until it expires. */
  async function signOut(request: Request): Promise<NextResponse> {
    const requestId = requestIdFrom(request.headers);
    if (isCrossSiteWrite(request)) return crossSite(requestId);

    const response = new NextResponse(null, {
      status: 204,
      headers: { 'cache-control': 'no-store', 'x-request-id': requestId },
    });
    clearSessionCookie(response, identity, ctx.env().secureCookie);
    return response;
  }

  return { GET: current, POST: signIn, DELETE: signOut, register: { POST: register } };
}

// ---------------------------------------------------------------------------------------------

function crossSite(requestId: string): NextResponse {
  return errorResponse(403, 'FORBIDDEN', 'This request must be sent from this app.', requestId);
}

function badBody(requestId: string): NextResponse {
  return errorResponse(400, 'BAD_REQUEST', 'The request body must be a JSON object.', requestId);
}

function unexpectedAnswer(requestId: string): NextResponse {
  return errorResponse(
    502,
    'INTERNAL_ERROR',
    'The backend answered in a way this app does not understand.',
    requestId,
  );
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const bytes = await readBody(request, MAX_BODY_BYTES);
  if (bytes === 'too-large') return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseUser(value: unknown): User | null {
  if (!isRecord(value)) return null;
  const { id, role, name, email } = value;
  if (typeof id !== 'string' || !isRole(role)) return null;
  if (typeof name !== 'string' || typeof email !== 'string') return null;
  return { id, role, name, email };
}

/** The backend's login and register answer: `{ access_token, token_type, expires_in, user }`. */
function parseLoginResult(value: unknown): { token: string; maxAge: number; user: User } | null {
  if (!isRecord(value)) return null;
  const { access_token: token, expires_in: expiresIn } = value;
  const user = parseUser(value.user);
  if (typeof token !== 'string' || token === '' || !user) return null;
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn < 1) return null;
  return { token, maxAge: Math.floor(expiresIn), user };
}
