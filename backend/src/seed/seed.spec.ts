import { vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { assertSeedAllowed, seedDatabase, SeedRefused } from './seed.js';

// A database that fails the test if it is touched at all.
const untouchable = () => {
  const touched = vi.fn();
  const prisma = new Proxy({}, { get: (_target, property) => (touched(String(property)), vi.fn()) }) as unknown as PrismaClient;
  return { prisma, touched };
};

describe('assertSeedAllowed', () => {
  it.each(['development', 'test', undefined])('allows NODE_ENV=%s', (nodeEnv) => {
    expect(() => assertSeedAllowed({ password: 'demo-password', nodeEnv })).not.toThrow();
  });

  it('refuses production, whatever else is right', () => {
    expect(() => assertSeedAllowed({ password: 'demo-password', nodeEnv: 'production' })).toThrow(SeedRefused);
    expect(() => assertSeedAllowed({ password: 'demo-password', nodeEnv: 'production' })).toThrow(/production/);
  });

  it('refuses to run without a password, and says which variable', () => {
    expect(() => assertSeedAllowed({ password: '', nodeEnv: 'development' })).toThrow(SeedRefused);
    expect(() => assertSeedAllowed({ password: '', nodeEnv: 'development' })).toThrow(/SEED_PASSWORD/);
  });

  it.each([['1234567'], ['x'.repeat(129)]])('refuses a password outside 8 to 128 characters (%#)', (password) => {
    expect(() => assertSeedAllowed({ password, nodeEnv: 'development' })).toThrow(/8 to 128/);
  });

  it('takes the limits themselves', () => {
    expect(() => assertSeedAllowed({ password: 'x'.repeat(8), nodeEnv: 'development' })).not.toThrow();
    expect(() => assertSeedAllowed({ password: 'x'.repeat(128), nodeEnv: 'development' })).not.toThrow();
  });
});

describe('seedDatabase refusals', () => {
  it('never touches the database in production', async () => {
    const { prisma, touched } = untouchable();
    await expect(seedDatabase(prisma, { password: 'demo-password', nodeEnv: 'production' })).rejects.toThrow(SeedRefused);
    expect(touched).not.toHaveBeenCalled();
  });

  it('never touches the database without a password', async () => {
    const { prisma, touched } = untouchable();
    await expect(seedDatabase(prisma, { password: '', nodeEnv: 'development' })).rejects.toThrow(/SEED_PASSWORD/);
    expect(touched).not.toHaveBeenCalled();
  });

  it.each(['', 'nodots', 'has space.test', '.test', 'a@b.test', 'x.t'])('never touches the database for the email domain "%s"', async (emailDomain) => {
    const { prisma, touched } = untouchable();
    await expect(seedDatabase(prisma, { password: 'demo-password', nodeEnv: 'development', emailDomain })).rejects.toThrow(SeedRefused);
    expect(touched).not.toHaveBeenCalled();
  });
});
