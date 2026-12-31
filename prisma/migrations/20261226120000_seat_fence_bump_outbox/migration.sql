-- Fence seat leases, record each committed bump, and retry failed reconciles.
ALTER TABLE "WorkspaceBilling" ADD COLUMN "seatSyncFence" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "SeatBump" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "inviteId" TEXT,
    "amount" INTEGER NOT NULL,
    "compensatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeatBump_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SeatBump_workspaceId_compensatedAt_idx" ON "SeatBump"("workspaceId", "compensatedAt");
CREATE INDEX "SeatBump_inviteId_idx" ON "SeatBump"("inviteId");

ALTER TABLE "SeatBump" ADD CONSTRAINT "SeatBump_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SeatSyncOutbox" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SeatSyncOutbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SeatSyncOutbox_workspaceId_key" ON "SeatSyncOutbox"("workspaceId");

ALTER TABLE "SeatSyncOutbox" ADD CONSTRAINT "SeatSyncOutbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
