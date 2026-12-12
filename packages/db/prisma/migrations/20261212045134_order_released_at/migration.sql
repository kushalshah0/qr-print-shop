-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "released_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "orders_shop_id_released_at_idx" ON "orders"("shop_id", "released_at");
