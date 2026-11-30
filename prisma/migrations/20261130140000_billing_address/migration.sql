ALTER TABLE "WorkspaceBilling" ADD COLUMN IF NOT EXISTS "billingCountry" TEXT;
ALTER TABLE "WorkspaceBilling" ADD COLUMN IF NOT EXISTS "billingRegion" TEXT;
ALTER TABLE "WorkspaceBilling" ADD COLUMN IF NOT EXISTS "autoCloseEmptySeats" BOOLEAN NOT NULL DEFAULT false;
