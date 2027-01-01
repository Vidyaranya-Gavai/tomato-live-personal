import { PasswordService } from '../auth/password.service.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { Role } from '../generated/prisma/enums.js';
import { CUSTOMERS, RESTAURANTS, RIDERS } from './seed-data.js';

// Puts demo data in the database: restaurants with menus, customers and riders, all able to sign in.
//
// The rule it follows: it ADDS WHAT IS MISSING and changes nothing that is already there. So it is safe to run
// twice, and safe to run after someone has edited a menu or changed a password. (A consequence: a different
// SEED_PASSWORD on a later run does not change the password of an account that exists. Delete the account to
// have it made again.)

export const DEFAULT_EMAIL_DOMAIN = 'tomato.test';

// Why the seed will not run. The command prints the message and exits; it is not a crash.
export class SeedRefused extends Error {}

export interface SeedOptions {
  // What every seeded account signs in with.
  password: string;
  // NODE_ENV as the process sees it. The seed never runs in production: demo accounts with a shared,
  // documented password must not exist where real people sign in.
  nodeEnv: string | undefined;
  // The accounts are `customer1@<domain>`, `rider1@<domain>`, `restaurant1@<domain>` and so on. Tests pass their
  // own domain, so they can never meet (or delete) the accounts of a developer's real seed.
  emailDomain?: string;
}

export interface Counts {
  users: number;
  restaurants: number;
  menuItems: number;
}

export interface SeedReport {
  created: Counts;
  alreadyThere: Counts;
  accounts: { role: Role; email: string; name: string }[];
}

// Checked before anything else, including before the command opens a database connection.
export function assertSeedAllowed(options: Pick<SeedOptions, 'password' | 'nodeEnv'>): void {
  if (options.nodeEnv === 'production') {
    throw new SeedRefused('Refusing to seed: NODE_ENV is production. Seed data is for development and demos.');
  }
  if (!options.password) {
    throw new SeedRefused('Refusing to seed: set SEED_PASSWORD, the password every seeded account will sign in with.');
  }
  if (options.password.length < 8 || options.password.length > 128) {
    throw new SeedRefused('Refusing to seed: SEED_PASSWORD must be 8 to 128 characters, like any password here.');
  }
}

export async function seedDatabase(prisma: PrismaClient, options: SeedOptions): Promise<SeedReport> {
  assertSeedAllowed(options);
  const domain = options.emailDomain ?? DEFAULT_EMAIL_DOMAIN;
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(domain)) {
    throw new SeedRefused(`Refusing to seed: "${domain}" is not a domain name.`);
  }

  // Hashed once, before the transaction (it is slow on purpose): every account has the same password.
  const passwordHash = await new PasswordService().hash(options.password);

  const report: SeedReport = {
    created: { users: 0, restaurants: 0, menuItems: 0 },
    alreadyThere: { users: 0, restaurants: 0, menuItems: 0 },
    accounts: [],
  };

  await prisma.$transaction(
    async (tx) => {
      // Two seeds at the same moment would each see "missing" and both add it. This makes the second wait
      // for the first (released when the transaction ends).
      await tx.$executeRaw`select pg_advisory_xact_lock(hashtext('tomato-live-seed'))`;

      async function ensureUser(role: Role, email: string, name: string, at?: { lat?: number; lng?: number }): Promise<string> {
        report.accounts.push({ role, email, name });
        const found = await tx.user.findUnique({ where: { email }, select: { id: true, role: true } });
        if (found) {
          if (found.role !== role) {
            throw new SeedRefused(`Refusing to seed: ${email} already exists as a ${found.role}, and the seed needs it to be a ${role}.`);
          }
          report.alreadyThere.users++;
          return found.id;
        }
        const created = await tx.user.create({
          data: { role, name, email, passwordHash, defaultLat: at?.lat ?? null, defaultLng: at?.lng ?? null },
          select: { id: true },
        });
        report.created.users++;
        return created.id;
      }

      for (const [i, person] of CUSTOMERS.entries()) {
        await ensureUser('CUSTOMER', `customer${i + 1}@${domain}`, person.name, person);
      }

      for (const [i, person] of RIDERS.entries()) {
        const id = await ensureUser('RIDER', `rider${i + 1}@${domain}`, person.name);
        // A rider is a user plus a riders row (capacity and status live there); offline until they ping.
        await tx.rider.upsert({ where: { id }, update: {}, create: { id } });
      }

      for (const [i, spec] of RESTAURANTS.entries()) {
        const ownerId = await ensureUser('RESTAURANT', `restaurant${i + 1}@${domain}`, spec.owner);

        // Found by its owner, not its name: if the owner has renamed it, it is still theirs and is left as it is.
        let restaurant = await tx.restaurant.findFirst({ where: { ownerUserId: ownerId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
        if (restaurant) {
          report.alreadyThere.restaurants++;
        } else {
          restaurant = await tx.restaurant.create({
            data: { ownerUserId: ownerId, name: spec.name, lat: spec.lat, lng: spec.lng, avgPrepMin: spec.avgPrepMin },
            select: { id: true },
          });
          report.created.restaurants++;
        }

        const have = new Set((await tx.menuItem.findMany({ where: { restaurantId: restaurant.id }, select: { name: true } })).map((item) => item.name));
        const missing = spec.menu.map((item, position) => ({ item, position })).filter(({ item }) => !have.has(item.name));
        if (missing.length > 0) {
          await tx.menuItem.createMany({
            data: missing.map(({ item, position }) => ({
              restaurantId: restaurant.id,
              name: item.name,
              description: item.description,
              price: item.price,
              sortOrder: position,
            })),
          });
        }
        report.created.menuItems += missing.length;
        report.alreadyThere.menuItems += spec.menu.length - missing.length;
      }
    },
    { timeout: 30_000, maxWait: 30_000 },
  );

  return report;
}
