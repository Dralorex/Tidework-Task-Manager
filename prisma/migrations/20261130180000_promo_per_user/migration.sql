ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "maxPerUser" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "PromoRedemption" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "PromoRedemption" ADD COLUMN IF NOT EXISTS "redeemedUsername" TEXT NOT NULL DEFAULT '';
ALTER TABLE "PromoRedemption" ADD COLUMN IF NOT EXISTS "workspaceName" TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS "PromoRedemption_userId_idx" ON "PromoRedemption"("userId");
CREATE INDEX IF NOT EXISTS "PromoRedemption_promoCodeId_userId_idx"
  ON "PromoRedemption"("promoCodeId", "userId");

DO $$ BEGIN
  ALTER TABLE "PromoRedemption"
    ADD CONSTRAINT "PromoRedemption_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
