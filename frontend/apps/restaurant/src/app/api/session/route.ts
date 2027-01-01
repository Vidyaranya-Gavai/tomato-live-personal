import { auth } from '@/auth';

// Sign in (POST), who am I (GET) and sign out (DELETE). The token is kept in an httpOnly cookie.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const { GET, POST, DELETE } = auth.session;
