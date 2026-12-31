import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CompletedDeletePanel } from "@/app/components/completed-delete-panel";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { countCompletedInScope } from "@/lib/completed-delete";
import { canManagePeople, requireMembership } from "@/lib/permissions";
import { assertCanAccessFolder } from "@/lib/folder-access";
import { openUndoBatches } from "@/lib/undo";

export const metadata = {
  title: "Delete completed tasks",
  description: "Remove completed tasks from this workspace.",
};

export default async function CompletedDeletePage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ folder?: string }>;
}) {
  const { workspaceId } = await params;
  const folderId = (await searchParams).folder?.trim() || null;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const membership = await requireMembership(workspaceId, user.id).catch(() => null);
  if (!membership) notFound();
  const actor = {
    userId: user.id,
    membershipId: membership.id,
    role: membership.role,
  };
  const previewCount = await countCompletedInScope(
    workspaceId,
    folderId,
    actor,
  );
  if (!canManagePeople(membership.role) && previewCount === 0) {
    redirect(`/app/w/${workspaceId}`);
  }

  if (folderId) {
    const access = await assertCanAccessFolder({
      workspaceId,
      folderId,
      membershipId: membership.id,
      membershipRole: membership.role,
    });
    if (!access.ok) redirect(`/app/w/${workspaceId}`);
  }

  const folder = folderId
    ? await prisma.folder.findFirst({
        where: { id: folderId, workspaceId },
        select: { name: true },
      })
    : null;
  const [workspace, completedCount, undos] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } }),
    countCompletedInScope(workspaceId, folder ? folderId : null, actor),
    openUndoBatches(workspaceId),
  ]);
  if (!workspace) notFound();
  const scopeLabel = folder ? `in ${folder.name} and the folders under it` : "in this workspace";

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link href={`/app/w/${workspaceId}`} className="text-sm text-[#0A3D45]/60 hover:underline">
        ← {workspace.name}
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Completed tasks
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        Delete the history on completed tasks, or delete the tasks themselves, {scopeLabel}. Either choice can be undone for 3 days.
      </p>
      <div className="mt-8">
        <CompletedDeletePanel
          workspaceId={workspaceId}
          folderId={folder ? folderId : null}
          scopeLabel={scopeLabel}
          completedCount={completedCount}
          undos={undos
            .filter(
              (batch) =>
                (batch.kind === "completed_history" ||
                  batch.kind === "completed_tasks") &&
                (canManagePeople(membership.role) || batch.actorId === user.id),
            )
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
