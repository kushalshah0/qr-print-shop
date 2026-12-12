-- CreateEnum
CREATE TYPE "ShopStatus" AS ENUM ('active', 'suspended');

-- CreateEnum
CREATE TYPE "ShopUserRole" AS ENUM ('owner', 'staff');

-- CreateEnum
CREATE TYPE "ColorMode" AS ENUM ('bw', 'color');

-- CreateEnum
CREATE TYPE "Sides" AS ENUM ('single', 'double');

-- CreateEnum
CREATE TYPE "PaperSize" AS ENUM ('A4');

-- CreateEnum
CREATE TYPE "Layout" AS ENUM ('fit', 'id_card', 'passport', 'n_up');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('draft', 'awaiting_payment', 'payment_claimed', 'queued', 'printing', 'ready', 'completed', 'failed', 'expired');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('pay_first', 'pay_at_pickup');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('unpaid', 'claimed', 'paid', 'written_off');

-- CreateEnum
CREATE TYPE "FileKind" AS ENUM ('pdf', 'photo', 'id_card');

-- CreateEnum
CREATE TYPE "FileStatus" AS ENUM ('uploading', 'processing', 'processed', 'rejected', 'sent', 'printing', 'done', 'failed');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('static_qr', 'counter', 'pickup', 'khalti', 'esewa', 'fonepay');

-- CreateEnum
CREATE TYPE "PaymentRecordStatus" AS ENUM ('claimed', 'confirmed', 'rejected', 'written_off');

-- CreateEnum
CREATE TYPE "PrintEventKind" AS ENUM ('sent', 'printing', 'done', 'failed');

-- CreateTable
CREATE TABLE "shops" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "status" "ShopStatus" NOT NULL DEFAULT 'active',
    "is_open" BOOLEAN NOT NULL DEFAULT true,
    "plan" TEXT NOT NULL DEFAULT 'trial',
    "plan_expires_at" TIMESTAMP(3),
    "allow_pay_at_pickup" BOOLEAN NOT NULL DEFAULT false,
    "pay_at_pickup_limit_paisa" INTEGER NOT NULL DEFAULT 10000,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_users" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "role" "ShopUserRole" NOT NULL DEFAULT 'staff',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_rules" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "color_mode" "ColorMode" NOT NULL,
    "sides" "Sides" NOT NULL,
    "paper_size" "PaperSize" NOT NULL DEFAULT 'A4',
    "layout" "Layout" NOT NULL DEFAULT 'fit',
    "price_per_page_paisa" INTEGER NOT NULL,
    "min_order_paisa" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "price_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_qr_codes" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "image_key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_qr_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "pickup_code" TEXT NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'draft',
    "payment_mode" "PaymentMode",
    "payment_method" "PaymentMethod",
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'unpaid',
    "total_paisa" INTEGER NOT NULL DEFAULT 0,
    "customer_phone" TEXT,
    "customer_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_files" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "original_name" TEXT NOT NULL,
    "storage_key" TEXT,
    "print_key" TEXT,
    "thumbnail_key" TEXT,
    "declared_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "kind" "FileKind",
    "layout" "Layout" NOT NULL DEFAULT 'fit',
    "page_count" INTEGER,
    "copies" INTEGER NOT NULL DEFAULT 1,
    "color_mode" "ColorMode" NOT NULL DEFAULT 'bw',
    "sides" "Sides" NOT NULL DEFAULT 'single',
    "paper_size" "PaperSize" NOT NULL DEFAULT 'A4',
    "page_range" TEXT,
    "billable_pages" INTEGER NOT NULL DEFAULT 0,
    "price_paisa" INTEGER NOT NULL DEFAULT 0,
    "status" "FileStatus" NOT NULL DEFAULT 'uploading',
    "error_message" TEXT,
    "files_deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "order_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "status" "PaymentRecordStatus" NOT NULL,
    "confirmed_by" UUID,
    "confirmed_at" TIMESTAMP(3),
    "provider_txn_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agents" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "device_name" TEXT NOT NULL DEFAULT '',
    "token_hash" TEXT,
    "pairing_code_hash" TEXT,
    "pairing_expires_at" TIMESTAMP(3),
    "last_seen_at" TIMESTAMP(3),
    "version" TEXT,
    "printers" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "print_events" (
    "id" UUID NOT NULL,
    "order_file_id" UUID NOT NULL,
    "agent_id" UUID,
    "event" "PrintEventKind" NOT NULL,
    "message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "print_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_events" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "event" TEXT NOT NULL,
    "from_status" "OrderStatus" NOT NULL,
    "to_status" "OrderStatus" NOT NULL,
    "actor" TEXT NOT NULL,
    "message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "shops_slug_key" ON "shops"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "shop_users_phone_key" ON "shop_users"("phone");

-- CreateIndex
CREATE INDEX "shop_users_shop_id_idx" ON "shop_users"("shop_id");

-- CreateIndex
CREATE UNIQUE INDEX "price_rules_shop_id_color_mode_sides_paper_size_layout_key" ON "price_rules"("shop_id", "color_mode", "sides", "paper_size", "layout");

-- CreateIndex
CREATE INDEX "shop_qr_codes_shop_id_idx" ON "shop_qr_codes"("shop_id");

-- CreateIndex
CREATE INDEX "orders_shop_id_status_idx" ON "orders"("shop_id", "status");

-- CreateIndex
CREATE INDEX "orders_shop_id_pickup_code_idx" ON "orders"("shop_id", "pickup_code");

-- CreateIndex
CREATE INDEX "orders_status_expires_at_idx" ON "orders"("status", "expires_at");

-- CreateIndex
CREATE INDEX "order_files_order_id_idx" ON "order_files"("order_id");

-- CreateIndex
CREATE INDEX "payments_order_id_idx" ON "payments"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "agents_token_hash_key" ON "agents"("token_hash");

-- CreateIndex
CREATE INDEX "agents_shop_id_idx" ON "agents"("shop_id");

-- CreateIndex
CREATE INDEX "print_events_order_file_id_idx" ON "print_events"("order_file_id");

-- CreateIndex
CREATE INDEX "order_events_order_id_idx" ON "order_events"("order_id");

-- AddForeignKey
ALTER TABLE "shop_users" ADD CONSTRAINT "shop_users_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_rules" ADD CONSTRAINT "price_rules_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_qr_codes" ADD CONSTRAINT "shop_qr_codes_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_files" ADD CONSTRAINT "order_files_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agents" ADD CONSTRAINT "agents_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "print_events" ADD CONSTRAINT "print_events_order_file_id_fkey" FOREIGN KEY ("order_file_id") REFERENCES "order_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "print_events" ADD CONSTRAINT "print_events_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
