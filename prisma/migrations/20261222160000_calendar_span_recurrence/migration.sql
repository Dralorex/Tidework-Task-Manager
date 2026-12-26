-- AlterTable
ALTER TABLE "PersonalCalendarEvent" ADD COLUMN "endDate" TIMESTAMP(3);
ALTER TABLE "PersonalCalendarEvent" ADD COLUMN "recurrenceCadence" TEXT;
ALTER TABLE "PersonalCalendarEvent" ADD COLUMN "recurrenceUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "WorkspaceCalendarEvent" ADD COLUMN "endDate" TIMESTAMP(3);
ALTER TABLE "WorkspaceCalendarEvent" ADD COLUMN "recurrenceCadence" TEXT;
ALTER TABLE "WorkspaceCalendarEvent" ADD COLUMN "recurrenceUntil" TIMESTAMP(3);
