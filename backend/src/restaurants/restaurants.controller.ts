import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { ApiErrorResponses } from '../common/swagger/api-error-responses.decorator.js';
import { BEARER_AUTH } from '../common/swagger/setup-swagger.js';
import { UuidParam } from '../common/validation/uuid-param.decorator.js';
import { Role } from '../generated/prisma/enums.js';
import { menuItemSchema, myRestaurantsSchema, restaurantListSchema, restaurantSchema, restaurantWithMenuSchema } from './restaurants.responses.js';
import {
  type CreateMenuItemBody,
  createMenuItemSchema,
  type ListRestaurantsQuery,
  listRestaurantsQuerySchema,
  type UpdateMenuItemBody,
  updateMenuItemSchema,
  type UpdateRestaurantBody,
  updateRestaurantSchema,
} from './restaurants.schemas.js';
import { RestaurantsService } from './restaurants.service.js';

const restaurantId = () => UuidParam({ name: 'id', notFound: 'Restaurant not found' });
const itemId = () => UuidParam({ name: 'itemId', notFound: 'Menu item not found' });
const RESTAURANT_ID = ApiParam({ name: 'id', description: 'Restaurant id', schema: { type: 'string', format: 'uuid' } });
const ITEM_ID = ApiParam({ name: 'itemId', description: 'Menu item id', schema: { type: 'string', format: 'uuid' } });

@ApiTags('restaurants')
@Controller('restaurants')
export class RestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Browse restaurants',
    description:
      'Open restaurants that have at least one item to order. With `near_lat` and `near_lng` they come nearest first ' +
      'with `distance_m`; without, by name. Pages of `limit` (default 20, at most 50): pass `next_cursor` back as `cursor`.',
  })
  @ApiOkResponse({ description: 'One page of restaurants', standardSchema: restaurantListSchema })
  @ApiErrorResponses(400, 429)
  list(@Query({ schema: listRestaurantsQuerySchema }) query: ListRestaurantsQuery) {
    return this.restaurants.list(query);
  }

  // Declared before ':id' so "mine" is never read as an id.
  @Get('mine')
  @Roles(Role.RESTAURANT)
  @ApiBearerAuth(BEARER_AUTH)
  @ApiOperation({
    summary: 'My restaurants, with every menu item',
    description: 'The signed-in owner’s restaurants, each with its whole menu, sold out items included.',
  })
  @ApiOkResponse({ description: 'The caller’s restaurants', standardSchema: myRestaurantsSchema })
  @ApiErrorResponses(401, 403, 429)
  mine(@CurrentUser() user: AuthUser) {
    return this.restaurants.mine(user.id);
  }

  @Get(':id')
  @Public()
  @RESTAURANT_ID
  @ApiOperation({
    summary: 'One restaurant and its menu',
    description: 'The items a customer can order now, in menu order. A closed restaurant is returned with `is_open: false`.',
  })
  @ApiOkResponse({ description: 'The restaurant and its available items', standardSchema: restaurantWithMenuSchema })
  @ApiErrorResponses(404, 429)
  get(@restaurantId() id: string) {
    return this.restaurants.get(id);
  }

  @Patch(':id')
  @Roles(Role.RESTAURANT)
  @ApiBearerAuth(BEARER_AUTH)
  @RESTAURANT_ID
  @ApiOperation({
    summary: 'Change my restaurant',
    description: 'Name, average prep time, or open/closed. Only the owner; anyone else gets 404.',
  })
  @ApiOkResponse({ description: 'The restaurant as it is now', standardSchema: restaurantSchema })
  @ApiErrorResponses(400, 401, 403, 404, 429)
  update(
    @CurrentUser() user: AuthUser,
    @restaurantId() id: string,
    @Body({ schema: updateRestaurantSchema }) body: UpdateRestaurantBody,
  ) {
    return this.restaurants.update(user.id, id, body);
  }

  @Post(':id/menu-items')
  @Roles(Role.RESTAURANT)
  @ApiBearerAuth(BEARER_AUTH)
  @RESTAURANT_ID
  @ApiOperation({
    summary: 'Add a menu item',
    description: 'Prices are rupees with at most two decimals. Without `sort_order` the item goes to the end. A menu holds at most 200 items.',
  })
  @ApiCreatedResponse({ description: 'The new item', standardSchema: menuItemSchema })
  @ApiErrorResponses(400, 401, 403, 404, 409, 429)
  createItem(
    @CurrentUser() user: AuthUser,
    @restaurantId() id: string,
    @Body({ schema: createMenuItemSchema }) body: CreateMenuItemBody,
  ) {
    return this.restaurants.createMenuItem(user.id, id, body);
  }

  @Patch(':id/menu-items/:itemId')
  @Roles(Role.RESTAURANT)
  @ApiBearerAuth(BEARER_AUTH)
  @RESTAURANT_ID
  @ITEM_ID
  @ApiOperation({
    summary: 'Change a menu item',
    description: 'Any of name, description, price, availability, position. Orders already placed keep the price they were placed at.',
  })
  @ApiOkResponse({ description: 'The item as it is now', standardSchema: menuItemSchema })
  @ApiErrorResponses(400, 401, 403, 404, 429)
  updateItem(
    @CurrentUser() user: AuthUser,
    @restaurantId() id: string,
    @itemId() item: string,
    @Body({ schema: updateMenuItemSchema }) body: UpdateMenuItemBody,
  ) {
    return this.restaurants.updateMenuItem(user.id, id, item, body);
  }

  @Delete(':id/menu-items/:itemId')
  @HttpCode(204)
  @Roles(Role.RESTAURANT)
  @ApiBearerAuth(BEARER_AUTH)
  @RESTAURANT_ID
  @ITEM_ID
  @ApiOperation({
    summary: 'Remove a menu item',
    description: 'Orders already placed keep their own copy of the item, so they are not affected. To hide an item for a while, set `is_available` to false instead.',
  })
  @ApiNoContentResponse({ description: 'Removed' })
  @ApiErrorResponses(401, 403, 404, 429)
  async deleteItem(@CurrentUser() user: AuthUser, @restaurantId() id: string, @itemId() item: string): Promise<void> {
    await this.restaurants.deleteMenuItem(user.id, id, item);
  }
}
