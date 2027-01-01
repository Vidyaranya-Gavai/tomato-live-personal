// Placeholder home page. The real screens arrive in the later tasks of the frontend plan.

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
  return (
    <main>
      <h1>Tomato Live Rider</h1>
      <p>Go online, take offers and deliver.</p>
      <p>
        Signs in as <strong>RIDER</strong>. This page is a placeholder.
      </p>
      <p>Backend: {up ? 'reachable' : 'not reachable'}</p>
    </main>
  );
}
