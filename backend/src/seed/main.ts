import { PrismaPg } from '@prisma/adapter-pg';
import { envSchema } from '../config/env.schema.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { assertSeedAllowed, type Counts, seedDatabase, SeedRefused } from './seed.js';

// `npm run db:seed` (after a build; the script builds first). Reads the same .env as the app, plus SEED_PASSWORD.
//
//   SEED_PASSWORD=<8 to 128 characters>   what every seeded account signs in with
//
// It refuses to run when NODE_ENV is production, or without SEED_PASSWORD, and says so before it touches the
// database. See seed.ts for what it does, and what it leaves alone.

const line = (label: string, created: number, there: number) =>
  `  ${label.padEnd(12)} ${String(created).padStart(3)} added, ${String(there).padStart(3)} already there`;

async function main(): Promise<void> {
  const options = { password: process.env.SEED_PASSWORD ?? '', nodeEnv: process.env.NODE_ENV };
  assertSeedAllowed(options);

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new SeedRefused(`The environment is not valid (the seed reads the same .env as the app):\n${problems}`);
  }
  const env = parsed.data;

  // Where it is about to write, without the credentials in the URL.
  const target = new URL(env.DATABASE_URL);
  console.log(`Seeding ${target.hostname}:${target.port || '5432'}${target.pathname} (schema ${env.DB_SCHEMA})`);

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: env.DATABASE_URL }, { schema: env.DB_SCHEMA }),
  });
  try {
    const report = await seedDatabase(prisma, options);
    const pair = (pick: (c: Counts) => number) => [pick(report.created), pick(report.alreadyThere)] as const;
    console.log(line('accounts', ...pair((c) => c.users)));
    console.log(line('restaurants', ...pair((c) => c.restaurants)));
    console.log(line('menu items', ...pair((c) => c.menuItems)));

    console.log('\nSign in with these, using SEED_PASSWORD as the password:');
    for (const account of report.accounts) console.log(`  ${account.role.padEnd(10)} ${account.email.padEnd(30)} ${account.name}`);
    if (report.alreadyThere.users > 0) {
      console.log('\nAccounts that were already there keep the password they had.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // A refusal is an answer, not a crash: the message and nothing else.
  console.error(error instanceof SeedRefused ? error.message : error);
  process.exitCode = 1;
});
