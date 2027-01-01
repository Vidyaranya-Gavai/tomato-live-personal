import { Module } from '@nestjs/common';
import { LocationModule } from '../location/location.module.js';
import { AdminController } from './admin.controller.js';
import { AdminOverviewService } from './admin-overview.service.js';
import { AdminRidersService } from './admin-riders.service.js';

@Module({
  imports: [LocationModule],
  controllers: [AdminController],
  providers: [AdminRidersService, AdminOverviewService],
})
export class AdminModule {}
