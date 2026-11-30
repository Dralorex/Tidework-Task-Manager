ALTER TABLE "WorkspaceBilling" ADD COLUMN IF NOT EXISTS "discountPercent" INTEGER;
ALTER TABLE "WorkspaceBilling" ADD COLUMN IF NOT EXISTS "discountEndsAt" TIMESTAMP(3);
ALTER TABLE "WorkspaceBilling" ADD COLUMN IF NOT EXISTS "stripeCouponId" TEXT;

ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "discountPercent" INTEGER NOT NULL DEFAULT 100;
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "durationMonths" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "stripeCouponId" TEXT;

CREATE INDEX IF NOT EXISTS "PromoCode_active_expiresAt_idx" ON "PromoCode"("active", "expiresAt");

CREATE TABLE IF NOT EXISTS "PromoRedemption" (
  "id" TEXT NOT NULL,
  "promoCodeId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "discountPercent" INTEGER NOT NULL,
  "durationMonths" INTEGER NOT NULL,
  "redeemedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PromoRedemption_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PromoRedemption_promoCodeId_workspaceId_key"
  ON "PromoRedemption"("promoCodeId", "workspaceId");
CREATE INDEX IF NOT EXISTS "PromoRedemption_workspaceId_idx" ON "PromoRedemption"("workspaceId");

DO $$ BEGIN
  ALTER TABLE "PromoRedemption"
    ADD CONSTRAINT "PromoRedemption_promoCodeId_fkey"
    FOREIGN KEY ("promoCodeId") REFERENCES "PromoCode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
