-- One-time folder grant confirmation tokens.
CREATE TABLE "FolderGrantConfirmUse" (
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FolderGrantConfirmUse_pkey" PRIMARY KEY ("token")
);

CREATE INDEX "FolderGrantConfirmUse_expiresAt_idx" ON "FolderGrantConfirmUse"("expiresAt");
