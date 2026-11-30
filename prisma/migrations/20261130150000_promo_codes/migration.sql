ALTER TABLE "WorkspaceBilling" ADD COLUMN IF NOT EXISTS "compAllPlans" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "PromoCode" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'all_plans',
  "maxRedemptions" INTEGER NOT NULL DEFAULT 1,
  "redemptionCount" INTEGER NOT NULL DEFAULT 0,
  "note" TEXT,
  "createdById" TEXT,
  "redeemedWorkspaceId" TEXT,
  "redeemedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PromoCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PromoCode_code_key" ON "PromoCode"("code");
CREATE INDEX IF NOT EXISTS "PromoCode_createdById_idx" ON "PromoCode"("createdById");
CREATE INDEX IF NOT EXISTS "PromoCode_redeemedWorkspaceId_idx" ON "PromoCode"("redeemedWorkspaceId");
