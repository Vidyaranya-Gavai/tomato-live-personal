import { createAuth } from '@tomato/auth';

// The one place this app is set up for sign-in. Its route files and src/proxy.ts import it.
// `guard.public` lists the pages anyone may open; every other page needs a signed-in user.
// Exact paths, or "/folder/*" for a folder and everything in it.
export const auth = createAuth({ app: 'restaurant', guard: { public: ['/'] } });
