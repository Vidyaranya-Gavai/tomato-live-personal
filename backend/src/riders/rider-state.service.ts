import { Injectable } from '@nestjs/common';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../db/prisma.service.js';
import { LocationStore } from '../location/location.store.js';
import { type RiderStateJson, toRiderState } from './rider-state.js';

@Injectable()
export class RiderStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: LocationStore,
  ) {}

  async get(riderId: string): Promise<RiderStateJson> {
    const row = await this.prisma.rider.findUnique({
      where: { id: riderId },
      select: { status: true, capacity: true, activeLoad: true, reserved: true },
    });
    if (!row) throw new AppException('NOT_FOUND', 'Rider not found');
    return toRiderState(row, await this.store.get(riderId));
  }
}
