-- AlterTable
ALTER TABLE "agents" ADD COLUMN     "settings" JSONB NOT NULL DEFAULT '{}';
