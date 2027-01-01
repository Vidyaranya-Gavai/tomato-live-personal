import { auth } from '@/auth';

// Next.js 16 calls this file proxy.ts (it was middleware.ts). It runs before every page request.
export const proxy = auth.guard;

// Next.js reads this at build time, so it has to be written out here, not imported.
// It skips the API routes, Next's own files and anything with a file extension.
export const config = {
  matcher: ['/((?!api/|_next/|favicon.ico|.*\\..*).*)'],
};
