import { auth } from '@/auth';

// Every browser call to the backend goes through here: /api/backend/<backend path>.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Lets a live tracking stream stay open for up to a minute before the browser reconnects.
// 60 is the highest value every Vercel plan accepts.
export const maxDuration = 60;

export const { GET, POST, PUT, PATCH, DELETE } = auth.backend;
