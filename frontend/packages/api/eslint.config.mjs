import { defineConfig, globalIgnores } from 'eslint/config';
import base from '@tomato/config/eslint-library';

export default defineConfig([
  ...base,
  // Written by `npm run api:generate`; not ours to lint.
  globalIgnores(['src/schema.d.ts']),
]);
