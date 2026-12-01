ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "chatRetention" TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "pendingDeleteAt" TIMESTAMP(3);
ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "taskStorageFullEmailedAt" TIMESTAMP(3);

ALTER TABLE "Task" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Task_deletedAt_idx" ON "Task"("deletedAt");

ALTER TABLE "ChatGroup" ADD COLUMN IF NOT EXISTS "parentGroupId" TEXT;
ALTER TABLE "ChatGroup" ADD COLUMN IF NOT EXISTS "folderId" TEXT;
ALTER TABLE "ChatGroup" ADD COLUMN IF NOT EXISTS "isSideChat" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "ChatGroup_parentGroupId_idx" ON "ChatGroup"("parentGroupId");
CREATE INDEX IF NOT EXISTS "ChatGroup_folderId_idx" ON "ChatGroup"("folderId");
CREATE INDEX IF NOT EXISTS "ChatGroup_isSideChat_idx" ON "ChatGroup"("isSideChat");

ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "masterWorkspaceId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Organization_masterWorkspaceId_key" ON "Organization"("masterWorkspaceId");

CREATE TABLE IF NOT EXISTS "UndoBatch" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "undoneAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UndoBatch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "UndoBatch_workspaceId_undoneAt_idx" ON "UndoBatch"("workspaceId", "undoneAt");
CREATE INDEX IF NOT EXISTS "UndoBatch_expiresAt_idx" ON "UndoBatch"("expiresAt");

DO $$ BEGIN
  ALTER TABLE "ChatGroup"
    ADD CONSTRAINT "ChatGroup_parentGroupId_fkey"
    FOREIGN KEY ("parentGroupId") REFERENCES "ChatGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "ChatGroup"
    ADD CONSTRAINT "ChatGroup_folderId_fkey"
    FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "Organization"
    ADD CONSTRAINT "Organization_masterWorkspaceId_fkey"
    FOREIGN KEY ("masterWorkspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "UndoBatch"
    ADD CONSTRAINT "UndoBatch_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
