-- Tie a push subscription to the sign-in that turned it on. Existing rows stay
-- unbound (NULL) until the app is next opened on that device.
ALTER TABLE "WebPushSubscription" ADD COLUMN "sessionId" TEXT;

CREATE INDEX "WebPushSubscription_sessionId_idx" ON "WebPushSubscription"("sessionId");

ALTER TABLE "WebPushSubscription"
  ADD CONSTRAINT "WebPushSubscription_sessionId_fkey"
  FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
