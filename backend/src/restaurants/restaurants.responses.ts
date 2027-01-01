import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import type { MenuItemJson, RestaurantJson, RestaurantListItemJson, RestaurantListJson, RestaurantWithMenuJson } from './restaurants.service.js';

// Response schemas for the OpenAPI document; the checks at the bottom keep them identical to what
// the code returns.

const restaurantShape = {
  id: z.uuid(),
  name: z.string(),
  lat: z.number(),
  lng: z.number(),
  avg_prep_min: z.number().int().describe('Minutes the kitchen usually takes'),
  is_open: z.boolean(),
};

export const menuItemSchema = z
  .object({
    id: z.uuid(),
    restaurant_id: z.uuid(),
    name: z.string(),
    description: z.string(),
    price: z.number().describe('Rupees, at most two decimals'),
    is_available: z.boolean(),
    sort_order: z.number().int().describe('Lower comes first'),
  })
  .meta({ id: 'MenuItem' });

export const restaurantSchema = z.object(restaurantShape).meta({ id: 'Restaurant' });

export const restaurantListItemSchema = z
  .object({ ...restaurantShape, distance_m: z.number().int().nullable().describe('Metres from near_lat/near_lng; null when no position was sent') })
  .meta({ id: 'RestaurantListItem' });

export const restaurantListSchema = z
  .object({
    restaurants: z.array(restaurantListItemSchema),
    next_cursor: z.string().nullable().describe('Send as `cursor` for the next page; null on the last page'),
  })
  .meta({ id: 'RestaurantList' });

export const restaurantWithMenuSchema = z
  .object({ ...restaurantShape, menu: z.array(menuItemSchema) })
  .meta({ id: 'RestaurantWithMenu' });

export const myRestaurantsSchema = z.object({ restaurants: z.array(restaurantWithMenuSchema) }).meta({ id: 'MyRestaurants' });

assertSameShape<Equal<z.infer<typeof menuItemSchema>, MenuItemJson>>();
assertSameShape<Equal<z.infer<typeof restaurantSchema>, RestaurantJson>>();
assertSameShape<Equal<z.infer<typeof restaurantListItemSchema>, RestaurantListItemJson>>();
assertSameShape<Equal<z.infer<typeof restaurantListSchema>, RestaurantListJson>>();
assertSameShape<Equal<z.infer<typeof restaurantWithMenuSchema>, RestaurantWithMenuJson>>();
