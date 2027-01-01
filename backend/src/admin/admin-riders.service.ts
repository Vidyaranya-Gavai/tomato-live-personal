import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.js';
import { PrismaService } from '../db/prisma.service.js';
import { LocationStore } from '../location/location.store.js';
import { type RiderStateJson, toRiderState } from '../riders/rider-state.js';
import type { AdminRidersQuery } from './admin.schemas.js';

export interface AdminRiderJson extends RiderStateJson {
  id: string;
  name: string;
}

export interface AdminRiderListJson {
  riders: AdminRiderJson[];
  next_cursor: string | null;
}

// Riders come back in id order, so a page starts after the last id of the one before.
const cursorShape = z.strictObject({ id: z.guid() });

@Injectable()
export class AdminRidersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: LocationStore,
  ) {}

  async list(query: AdminRidersQuery): Promise<AdminRiderListJson> {
    const after = query.cursor ? decodeCursor(query.cursor, cursorShape) : null;

    // One extra row tells whether another page exists without a second query.
    const rows = await this.prisma.rider.findMany({
      where: { ...(query.status && { status: query.status }), ...(after && { id: { gt: after.id } }) },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      select: { id: true, status: true, capacity: true, activeLoad: true, reserved: true, user: { select: { name: true } } },
    });
    const page = rows.slice(0, query.limit);
    const positions = await this.store.getMany(page.map((row) => row.id));

    return {
      riders: page.map((row) => ({ id: row.id, name: row.user.name, ...toRiderState(row, positions.get(row.id) ?? null) })),
      next_cursor: rows.length > query.limit ? encodeCursor({ id: page[page.length - 1]!.id }) : null,
    };
  }
}
