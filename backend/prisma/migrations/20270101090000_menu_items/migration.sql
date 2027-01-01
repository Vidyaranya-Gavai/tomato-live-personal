-- Restaurants get a menu, and can close. Orders keep working without a menu: an order still
-- accepts caller-priced items, and one placed from the menu copies each line's name and price
-- into orders.items, so a later price change or a deleted menu item never touches it.

-- AlterTable
ALTER TABLE "restaurants" ADD COLUMN "is_open" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "menu_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "restaurant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "price" DECIMAL(10,2) NOT NULL,
    "is_available" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "menu_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "menu_items_restaurant_id_sort_order_idx" ON "menu_items"("restaurant_id", "sort_order");

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (Prisma's schema language cannot express CHECK constraints): a price is never negative.
ALTER TABLE "menu_items"
  ADD CONSTRAINT "menu_items_price_non_negative" CHECK ("price" >= 0);
