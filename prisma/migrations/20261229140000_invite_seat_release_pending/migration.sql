-- A declined or expired invite whose seat release has not finished.
ALTER TABLE "Invite" ADD COLUMN "seatReleasePendingAt" TIMESTAMP(3);
