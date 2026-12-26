-- Record who deleted a task so that person can undo within the window.
ALTER TABLE "Task" ADD COLUMN "deletedById" TEXT;
