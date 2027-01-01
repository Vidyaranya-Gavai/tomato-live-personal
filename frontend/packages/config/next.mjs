import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Lets the four apps share one env file.
 *
 * Next reads `.env*` files from the folder it runs in (`apps/<name>`) and does not read them a
 * second time from anywhere else. This reads the same files from the `frontend/` folder two levels
 * up, so `frontend/.env.local` serves every app. A value that is already set is never replaced, so
 * the order of precedence is: the real environment, then the app's own files, then these.
 *
 * Call it at the top of each app's `next.config.ts`, which Next evaluates with the app's folder
 * as the working directory. Changes to the shared file need a restart of the dev server.
 *
 * @param {string} [appDir] the app's folder; defaults to the working directory
 */
export function loadSharedEnv(appDir = process.cwd()) {
  const sharedDir = path.resolve(appDir, '..', '..');
  const mode =
    process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test'
      ? process.env.NODE_ENV
      : 'development';

  // Next's own order, most specific first; `.env.local` is skipped in tests, as Next skips it.
  const files = [
    `.env.${mode}.local`,
    ...(mode === 'test' ? [] : ['.env.local']),
    `.env.${mode}`,
    '.env',
  ];
  for (const file of files) {
    const fullPath = path.join(sharedDir, file);
    if (existsSync(fullPath)) process.loadEnvFile(fullPath);
  }
}
