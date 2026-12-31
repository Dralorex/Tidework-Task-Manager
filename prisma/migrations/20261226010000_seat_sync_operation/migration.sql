-- Persist the in-flight seat-change operation so a retry reuses the same Stripe idempotency key.
ALTER TABLE "WorkspaceBilling" ADD COLUMN "seatSyncOperationId" TEXT;
ALTER TABLE "WorkspaceBilling" ADD COLUMN "seatSyncFingerprint" TEXT;
ALTER TABLE "WorkspaceBilling" ADD COLUMN "seatSyncStartedAt" TIMESTAMP(3);
