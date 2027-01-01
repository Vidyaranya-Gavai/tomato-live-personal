import { z } from 'zod';
import { cursorParam, limitParam } from '../common/pagination/page.js';
import { blankIsAbsent } from '../common/validation/query.js';

export const listRestaurantsQuerySchema = z
  .object({
    near_lat: blankIsAbsent(z.coerce.number().min(-90).max(90).optional()).describe('With near_lng: nearest first, and distance_m is filled in'),
    near_lng: blankIsAbsent(z.coerce.number().min(-180).max(180).optional()),
    limit: limitParam,
    cursor: cursorParam,
  })
  .refine((query) => (query.near_lat === undefined) === (query.near_lng === undefined), {
    path: ['near_lat'],
    message: 'Send near_lat and near_lng together, or neither',
  });
export type ListRestaurantsQuery = z.infer<typeof listRestaurantsQuerySchema>;

const hasAField = (body: object) => Object.values(body).some((value) => value !== undefined);
const NOTHING_TO_CHANGE = { message: 'Send at least one field to change' };

export const updateRestaurantSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    avg_prep_min: z.number().int().min(1).max(180).optional().describe('Minutes the kitchen usually takes; feeds the ETA'),
    is_open: z.boolean().optional().describe('A closed restaurant takes no new orders and leaves the public list'),
  })
  .refine(hasAField, NOTHING_TO_CHANGE);
export type UpdateRestaurantBody = z.infer<typeof updateRestaurantSchema>;

const menuName = z.string().trim().min(1).max(200);
const menuDescription = z.string().trim().max(1000);
// Rupees, with at most paise. Rejected rather than rounded: 19.999 silently becoming 20.00 would be a surprise.
const menuPrice = z
  .number()
  .min(0)
  .max(100_000)
  .refine((rupees) => Math.abs(rupees * 100 - Math.round(rupees * 100)) < 1e-6, 'A price can have at most two decimal places');
const sortOrder = z.number().int().min(0).max(100_000);

export const createMenuItemSchema = z.object({
  name: menuName,
  description: menuDescription.default(''),
  price: menuPrice.describe('Rupees'),
  is_available: z.boolean().default(true),
  sort_order: sortOrder.optional().describe('Lower comes first. Defaults to the end of the menu'),
});
export type CreateMenuItemBody = z.infer<typeof createMenuItemSchema>;

export const updateMenuItemSchema = z
  .object({
    name: menuName.optional(),
    description: menuDescription.optional(),
    price: menuPrice.optional().describe('Rupees'),
    is_available: z.boolean().optional(),
    sort_order: sortOrder.optional(),
  })
  .refine(hasAField, NOTHING_TO_CHANGE);
export type UpdateMenuItemBody = z.infer<typeof updateMenuItemSchema>;

// The most items one menu may hold. Restaurants sign up without approval, so the table needs a bound.
export const MAX_MENU_ITEMS = 200;
