import { AppException } from '../common/errors/app.exception.js';
import { type MenuRow, priceMenuLines } from './menu-pricing.js';

const row = (id: string, name: string, pricePaise: number, isAvailable = true): MenuRow => ({ id, name, pricePaise, isAvailable });
const menuOf = (...rows: MenuRow[]) => new Map(rows.map((r) => [r.id, r]));

const TIKKA = row('tikka', 'Paneer Tikka', 24950);
const NAAN = row('naan', 'Butter Naan', 3000);
const SOLD_OUT = row('soldout', 'Gulab Jamun', 9000, false);

function errorsOf(fn: () => unknown): { field: string; message: string }[] {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('VALIDATION_FAILED');
    return (error as AppException).details!.errors as { field: string; message: string }[];
  }
  throw new Error('expected a validation error');
}

describe('priceMenuLines', () => {
  it('takes name and price from the menu and adds the total in paise', () => {
    const priced = priceMenuLines(
      [
        { menuItemId: 'tikka', quantity: 2 },
        { menuItemId: 'naan', quantity: 4 },
      ],
      menuOf(TIKKA, NAAN),
    );
    expect(priced.items).toEqual([
      { name: 'Paneer Tikka', quantity: 2, price: 249.5 },
      { name: 'Butter Naan', quantity: 4, price: 30 },
    ]);
    expect(priced.totalPaise).toBe(2 * 24950 + 4 * 3000);
  });

  it('keeps prices with paise exact where floating point would not', () => {
    const priced = priceMenuLines([{ menuItemId: 'a', quantity: 3 }], menuOf(row('a', 'Dosa', 1999)));
    expect(priced.totalPaise).toBe(5997);
    expect(priced.items[0]!.price).toBe(19.99);
  });

  it('merges the same dish on several lines into one, in the order first seen', () => {
    const priced = priceMenuLines(
      [
        { menuItemId: 'naan', quantity: 1 },
        { menuItemId: 'tikka', quantity: 1 },
        { menuItemId: 'naan', quantity: 2 },
      ],
      menuOf(TIKKA, NAAN),
    );
    expect(priced.items.map((i) => [i.name, i.quantity])).toEqual([
      ['Butter Naan', 3],
      ['Paneer Tikka', 1],
    ]);
  });

  it('refuses an id that is not on this menu, without saying whose menu it is on', () => {
    const errors = errorsOf(() => priceMenuLines([{ menuItemId: 'elsewhere', quantity: 1 }], menuOf(TIKKA)));
    expect(errors).toEqual([{ field: 'items[0].menu_item_id', message: "This item is not on the restaurant's menu" }]);
  });

  it('refuses an unavailable item and names it', () => {
    const errors = errorsOf(() => priceMenuLines([{ menuItemId: 'soldout', quantity: 1 }], menuOf(SOLD_OUT)));
    expect(errors).toEqual([{ field: 'items[0].menu_item_id', message: '"Gulab Jamun" is not available right now' }]);
  });

  it('reports every problem at once, each against its own line', () => {
    const errors = errorsOf(() =>
      priceMenuLines(
        [
          { menuItemId: 'tikka', quantity: 1 },
          { menuItemId: 'soldout', quantity: 1 },
          { menuItemId: 'ghost', quantity: 1 },
        ],
        menuOf(TIKKA, SOLD_OUT),
      ),
    );
    expect(errors.map((e) => e.field)).toEqual(['items[1].menu_item_id', 'items[2].menu_item_id']);
  });

  it('refuses more than 100 of one dish, counting merged lines', () => {
    const errors = errorsOf(() =>
      priceMenuLines(
        [
          { menuItemId: 'naan', quantity: 60 },
          { menuItemId: 'naan', quantity: 60 },
        ],
        menuOf(NAAN),
      ),
    );
    expect(errors).toEqual([{ field: 'items[0].quantity', message: '"Butter Naan": at most 100 in one order' }]);
  });

  it('refuses a total too large for the database column', () => {
    const errors = errorsOf(() =>
      priceMenuLines([{ menuItemId: 'big', quantity: 100 }], menuOf(row('big', 'Banquet', 9_999_999_00))),
    );
    expect(errors[0]!.field).toBe('total');
  });
});
