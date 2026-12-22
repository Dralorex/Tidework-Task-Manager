-- Editors and members submit claimed work for review unless the owner enables auto-complete.
UPDATE "Membership" SET "mustSendApproval" = true WHERE "role" IN ('EDITOR', 'MEMBER');
