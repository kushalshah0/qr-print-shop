-- AlterTable
ALTER TABLE "order_files" ADD COLUMN     "color_pages" TEXT,
ADD COLUMN     "detected_color_pages" TEXT,
ADD COLUMN     "part_of" UUID,
ADD COLUMN     "print_pages" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "order_files_part_of_key" ON "order_files"("part_of");

