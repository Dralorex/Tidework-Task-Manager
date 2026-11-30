import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CompletedDeletePanel } from "@/app/components/completed-delete-panel";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canEditContent, requireMembership } from "@/lib/permissions";
import { openUndoBatches } from "@/lib/undo";

export default async function CompletedDeletePage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const membership = await requireMembership(workspaceId, user.id).catch(() => null);
  if (!membership) notFound();
  if (!canEditContent(membership.role)) redirect(`/app/w/${workspaceId}`);

  const [workspace, completedCount, undos] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } }),
    prisma.task.count({
      where: { workspaceId, status: "DONE", deletedAt: null },
    }),
    openUndoBatches(workspaceId),
  ]);
  if (!workspace) notFound();

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link href={`/app/w/${workspaceId}`} className="text-sm text-[#0A3D45]/60 hover:underline">
        ← {workspace.name}
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Completed tasks
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        Delete the history on completed tasks, or delete the tasks themselves. Either choice can be undone for 3 days.
      </p>
      <div className="mt-8">
        <CompletedDeletePanel
          workspaceId={workspaceId}
          completedCount={completedCount}
          undos={undos
            .filter((batch) => batch.kind === "completed_history" || batch.kind === "completed_tasks")
            .map((batch) => ({
              id: batch.id,
              label: batch.label,
              expiresAt: batch.expiresAt.toISOString(),
            }))}
        />
      </div>
    </main>
  );
}
