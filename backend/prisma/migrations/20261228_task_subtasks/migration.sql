-- AlterTable
ALTER TABLE "tasks" ADD COLUMN "parent_task_id" UUID;
ALTER TABLE "tasks" ADD COLUMN "blocking_field" TEXT;

-- CreateIndex
CREATE INDEX "tasks_parent_task_id_idx" ON "tasks"("parent_task_id");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_task_id_fkey" FOREIGN KEY ("parent_task_id") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
