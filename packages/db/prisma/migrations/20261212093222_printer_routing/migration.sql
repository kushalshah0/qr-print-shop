-- AlterTable
ALTER TABLE "agents" ADD COLUMN     "printer_roles" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "order_files" ADD COLUMN     "agent_id" UUID,
ADD COLUMN     "printer_name" TEXT;

-- CreateIndex
CREATE INDEX "order_files_agent_id_status_idx" ON "order_files"("agent_id", "status");

-- AddForeignKey
ALTER TABLE "order_files" ADD CONSTRAINT "order_files_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
