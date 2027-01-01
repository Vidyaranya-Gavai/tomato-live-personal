import type { NextConfig } from 'next';
import { loadSharedEnv } from '@tomato/config/next';

// Read frontend/.env.local as well as this app's own env files.
loadSharedEnv();

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Do not let 'next dev' write AGENTS.md into each app folder.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Workspace packages are TypeScript source with no build step. List each one this app imports,
  // for example ['@tomato/ui'].
  transpilePackages: [],
};

export default nextConfig;
