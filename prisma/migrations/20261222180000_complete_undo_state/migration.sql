-- Record completion origin so undo can restore the exact prior state.
ALTER TABLE "Task" ADD COLUMN "completedFromStatus" "TaskStatus";
ALTER TABLE "Task" ADD COLUMN "completedById" TEXT;
ALTER TABLE "Task" ADD COLUMN "completedSpawnedTaskId" TEXT;
