import { auth } from '@/auth';

// Create an account, then sign in. The role is always this app's own, whatever the browser sends.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const { POST } = auth.register;
