import { NextResponse, type NextRequest } from 'next/server';
import type { AppIdentity } from './apps';
import { clearSessionCookie } from './http';
import { readToken } from './jwt';

export interface GuardOptions {
  /**
   * Pages anyone may open, signed in or not. An entry is a path (`/`), or a path that ends in
   * `/*` for the page and everything below it (`/restaurants/*`). The sign-in, sign-up and
   * wrong-account pages need not be listed.
   */
  public?: string[];
  signInPath?: string;
  /** Ignored in an app that has no sign-up (the admin app). */
  signUpPath?: string;
  wrongAccountPath?: string;
  /** Where someone who is already signed in goes from the sign-in page. */
  homePath?: string;
}

/**
 * The route guard behind each app's `proxy.ts` (Next 16's name for middleware). It runs before a
 * page renders and sends people to the right place:
 *
 * - no session, or an expired or unreadable one, on a page that needs one: to the sign-in page
 *   (remembering where they were going in `?next=`), and an expired cookie is removed;
 * - a session for another app's role: to the wrong-account page;
 * - a good session on the sign-in or sign-up page: home.
 *
 * It reads the token without verifying it (see `readToken`), so it is a convenience, not the lock:
 * the backend checks the token on every call and the data never comes from here. Pages under
 * `/api` are not its business (they answer with JSON errors), so the app's matcher leaves them out.
 */
export function createRouteGuard(identity: AppIdentity, options: GuardOptions = {}) {
  const signInPath = options.signInPath ?? '/sign-in';
  // An app with no sign-up (admin) has no such page to keep open.
  const signUpPaths = identity.canRegister ? [options.signUpPath ?? '/sign-up'] : [];
  const wrongAccountPath = options.wrongAccountPath ?? '/wrong-account';
  const homePath = options.homePath ?? '/';
  const authPages = [signInPath, ...signUpPaths];
  const open = [...(options.public ?? []), ...authPages];

  return function guard(request: NextRequest): NextResponse {
    const { pathname, search } = request.nextUrl;
    const reading = readToken(request.cookies.get(identity.cookieName)?.value);
    const isOpen = open.some((pattern) => matchesPath(pathname, pattern));

    if (reading.state === 'valid') {
      if (reading.claims.role !== identity.role) {
        // Another role's session. Open pages still open (so the sign-in page can be used to switch
        // accounts), and the wrong-account page explains; everything else goes there.
        return isOpen || pathname === wrongAccountPath
          ? NextResponse.next()
          : redirect(request, wrongAccountPath);
      }
      if (authPages.some((page) => matchesPath(pathname, page)) || pathname === wrongAccountPath) {
        return redirect(request, homePath);
      }
      return NextResponse.next();
    }

    // No usable session.
    const response = isOpen
      ? NextResponse.next()
      : redirect(request, signInPath, { next: pathname + search });
    // An expired or damaged cookie is of no use to anyone: remove it.
    if (reading.state !== 'missing') clearSessionCookie(response, identity, secureOf(request));
    return response;
  };
}

/** A path matches an entry exactly, or (for `/x/*`) when it is `/x` or below it. */
export function matchesPath(pathname: string, pattern: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (pattern.endsWith('/*')) {
    const base = pattern.slice(0, -2) || '/';
    return base === '/' || path === base || path.startsWith(`${base}/`);
  }
  return path === pattern;
}

/**
 * A `?next=` value to send someone back to after signing in, only when it is a path on this site:
 * a full URL, `//host` or `/\host` would turn the sign-in page into an open redirect.
 */
export function safeRedirectPath(value: string | null | undefined, fallback = '/'): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return fallback;
  }
  return /[\u0000-\u001f]/.test(value) ? fallback : value;
}

function redirect(
  request: NextRequest,
  path: string,
  query?: Record<string, string>,
): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = path;
  url.search = '';
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
  return NextResponse.redirect(url);
}

// A removal is sent as Secure when the request came over https, which is when the cookie can have
// been set as Secure (a browser ignores a removal of a Secure cookie that arrives over http).
function secureOf(request: NextRequest): boolean {
  return request.nextUrl.protocol === 'https:';
}
