-- AlterTable
ALTER TABLE "User" ADD COLUMN "quickSettingsJson" TEXT;
ALTER TABLE "User" ADD COLUMN "workspaceSortJson" TEXT;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN "lastActivityAt" TIMESTAMP(3);
UPDATE "Workspace" SET "lastActivityAt" = "updatedAt" WHERE "lastActivityAt" IS NULL;
ALTER TABLE "Workspace" ALTER COLUMN "lastActivityAt" SET NOT NULL;
ALTER TABLE "Workspace" ALTER COLUMN "lastActivityAt" SET DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "Membership" ADD COLUMN "lastVisitedAt" TIMESTAMP(3);
