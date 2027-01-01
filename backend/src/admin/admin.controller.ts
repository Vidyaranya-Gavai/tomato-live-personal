import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/auth.decorators.js';
import { ApiErrorResponses } from '../common/swagger/api-error-responses.decorator.js';
import { BEARER_AUTH } from '../common/swagger/setup-swagger.js';
import { Role } from '../generated/prisma/enums.js';
import { AdminOverviewService } from './admin-overview.service.js';
import { AdminRidersService } from './admin-riders.service.js';
import { adminOverviewSchema, adminRiderListSchema } from './admin.responses.js';
import { type AdminRidersQuery, adminRidersQuerySchema, type OverviewQuery, overviewQuerySchema } from './admin.schemas.js';

// The ops dashboard. (`GET /api/admin/delays` is in the support module, next to the classifier it reports.)
@ApiTags('admin')
@ApiBearerAuth(BEARER_AUTH)
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly riders: AdminRidersService,
    private readonly overviews: AdminOverviewService,
  ) {}

  @Get('riders')
  @ApiOperation({
    summary: 'Every rider with their state (live map)',
    description:
      'Each rider with `name`, `status`, `capacity`, `active_load`, `reserved`, and the last position the server holds ' +
      '(`last_location`, `last_seen_at`; both null when none is stored), the same fields as `GET /api/riders/:id/state`. ' +
      'In id order, in pages of `limit` (default 200, at most 500) with `next_cursor`; `status` narrows it to online or ' +
      'offline riders. A rider who went quiet keeps their last known position, so compare `last_seen_at` with the clock ' +
      'before drawing them as live.',
  })
  @ApiOkResponse({ description: 'One page of riders', standardSchema: adminRiderListSchema })
  @ApiErrorResponses(400, 401, 403, 429)
  listRiders(@Query({ schema: adminRidersQuerySchema }) query: AdminRidersQuery) {
    return this.riders.list(query);
  }

  @Get('overview')
  @ApiOperation({
    summary: 'The day at a glance',
    description:
      'For one day (default today): the orders created in it by their current status, the average minutes of three ' +
      'stretches of an order’s life (placed to accepted, READY to a rider assigned, picked up to delivered; each over the ' +
      'orders that reached both ends, with the sample size), and how many riders are online right now. The day runs from ' +
      'midnight to midnight in `tz` (default Asia/Kolkata); `date` asks for another day.',
  })
  @ApiOkResponse({ description: 'The overview', standardSchema: adminOverviewSchema })
  @ApiErrorResponses(400, 401, 403, 429)
  overview(@Query({ schema: overviewQuerySchema }) query: OverviewQuery) {
    return this.overviews.overview(query);
  }
}
