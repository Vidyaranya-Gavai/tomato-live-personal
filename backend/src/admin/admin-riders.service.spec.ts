import { vi } from 'vitest';
import type { PrismaService } from '../db/prisma.service.js';
import type { LocationStore, RiderPosition } from '../location/location.store.js';
import { encodeCursor } from '../common/pagination/cursor.js';
import { AdminRidersService } from './admin-riders.service.js';

// Ids that sort the way their numbers do.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: id(n),
  status: 'ONLINE' as const,
  capacity: 2,
  activeLoad: 0,
  reserved: 0,
  user: { name: `Rider ${n}` },
  ...overrides,
});
const position = (lat: number): RiderPosition => ({ lat, lng: 73.8, updatedAtMs: Date.parse('2027-01-02T10:00:00.000Z'), recordedAtMs: 0 });

describe('AdminRidersService', () => {
  let findMany: ReturnType<typeof vi.fn>;
  let getMany: ReturnType<typeof vi.fn>;
  let service: AdminRidersService;

  beforeEach(() => {
    findMany = vi.fn().mockResolvedValue([]);
    getMany = vi.fn().mockResolvedValue(new Map());
    service = new AdminRidersService({ rider: { findMany } } as unknown as PrismaService, { getMany } as unknown as LocationStore);
  });

  it('asks for one row more than the page, in id order, with no filter by default', async () => {
    await service.list({ limit: 200 });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {}, orderBy: { id: 'asc' }, take: 201 }));
  });

  it('gives the last page with no cursor when the rows fit', async () => {
    findMany.mockResolvedValue([row(1), row(2)]);
    const page = await service.list({ limit: 2 });
    expect(page.riders.map((r) => r.id)).toEqual([id(1), id(2)]);
    expect(page.next_cursor).toBeNull();
  });

  it('cuts the extra row off and points the cursor at the last rider shown', async () => {
    findMany.mockResolvedValue([row(1), row(2), row(3)]);
    const page = await service.list({ limit: 2 });
    expect(page.riders.map((r) => r.id)).toEqual([id(1), id(2)]);
    expect(page.next_cursor).toBe(encodeCursor({ id: id(2) }));
  });

  it('starts after the id in the cursor', async () => {
    await service.list({ limit: 2, cursor: encodeCursor({ id: id(2) }) });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { gt: id(2) } } }));
  });

  it('keeps the status filter when paging', async () => {
    await service.list({ limit: 2, status: 'OFFLINE', cursor: encodeCursor({ id: id(2) }) });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'OFFLINE', id: { gt: id(2) } } }));
  });

  it.each([
    ['not base64 JSON', 'hello'],
    ['JSON of the wrong shape', encodeCursor({ created_at: 'x' })],
    ['an id that is not an id', encodeCursor({ id: 'nope' })],
    ['another list’s (it carries more than an id)', encodeCursor({ created_at: '2027-01-01T00:00:00.000Z', id: id(1) })],
  ])('refuses a cursor that is %s with a 400 on the cursor field', async (_name, cursor) => {
    await expect(service.list({ limit: 2, cursor })).rejects.toMatchObject({
      status: 400,
      details: { errors: [{ field: 'cursor' }] },
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('merges the positions in one lookup for the whole page, and leaves riders without one null', async () => {
    findMany.mockResolvedValue([row(1, { activeLoad: 1 }), row(2, { status: 'OFFLINE' })]);
    getMany.mockResolvedValue(new Map([[id(1), position(18.5)]]));

    const page = await service.list({ limit: 10 });

    expect(getMany).toHaveBeenCalledTimes(1);
    expect(getMany).toHaveBeenCalledWith([id(1), id(2)]);
    expect(page.riders[0]).toMatchObject({ id: id(1), name: 'Rider 1', status: 'ONLINE', active_load: 1, last_location: { lat: 18.5 } });
    expect(page.riders[1]).toMatchObject({ id: id(2), name: 'Rider 2', status: 'OFFLINE', last_location: null, last_seen_at: null });
  });

  it('does not look positions up for the row that only says there is another page', async () => {
    findMany.mockResolvedValue([row(1), row(2), row(3)]);
    await service.list({ limit: 2 });
    expect(getMany).toHaveBeenCalledWith([id(1), id(2)]);
  });
});
