import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// The ESLint setup for a package that is plain TypeScript, with no React and no Next.js (for
// example `@tomato/api`). The apps use `@tomato/config/eslint`, which adds the Next.js, React and
// accessibility rules on top of the same typescript-eslint rules.
export default defineConfig([
  ...tseslint.configs.recommended,
  {
    rules: {
      // A leading underscore marks a value that is deliberately unused.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  globalIgnores(['dist/**', 'coverage/**']),
]);
