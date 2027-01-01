// Placeholder home page. The real screens arrive in the later tasks of the frontend plan.

import { auth } from '@/auth';

// Read the backend address per request, not once at build time.
export const dynamic = 'force-dynamic';

async function backendIsUp(): Promise<boolean> {
  const base = process.env.BACKEND_URL;
  if (!base) return false;
  try {
    const response = await fetch(new URL('/health', base), {
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export default async function HomePage() {
  const up = await backendIsUp();
  const user = up ? await auth.getUser().catch(() => null) : null;
  return (
    <main>
      <h1>Tomato Live Restaurant</h1>
      <p>Run the order board and the menu.</p>
      <p>
        Signs in as <strong>RESTAURANT</strong>. This page is a placeholder.
      </p>
      <p>Backend: {up ? 'reachable' : 'not reachable'}</p>
      <p>
        {user ? (
          <>
            Signed in as <strong>{user.name}</strong> ({user.role})
          </>
        ) : (
          'Not signed in'
        )}
      </p>
    </main>
  );
}
