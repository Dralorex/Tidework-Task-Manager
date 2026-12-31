import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CombineWorkspacesForm } from "@/app/components/combine-workspaces-form";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { siblingWorkspaces, topLevelFolderPreview } from "@/lib/enterprise-workspaces";
import { isOwnerOnlyAction, requireMembership } from "@/lib/permissions";
import { openUndoBatches } from "@/lib/undo";

export const metadata = {
  title: "Combine workspaces",
  description: "Combine sibling workspaces.",
};

export default async function CombineWorkspacesPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ plan?: string; seats?: string }>;
}) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const membership = await requireMembership(workspaceId, user.id).catch(() => null);
  if (!membership) notFound();
  if (!isOwnerOnlyAction(membership.role)) redirect(`/app/w/${workspaceId}`);

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { name: true },
  });
  if (!workspace) notFound();
  const siblings = await siblingWorkspaces(workspaceId);
  const previews = await Promise.all(
    siblings.map(async (row) => ({
      ...row,
      folders: await topLevelFolderPreview(row.id),
    })),
  );
  const undos = await openUndoBatches(workspaceId);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link href={`/app/w/${workspaceId}/billing`} className="text-sm text-[#0A3D45]/60 hover:underline">
        ← Billing
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Combine workspaces
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        Pick the workspace that stays. Nest another workspace’s folders inside it, or delete a workspace by typing its name. A delete or nest can be undone for 3 days.
      </p>
      <div className="mt-8">
        <CombineWorkspacesForm
          currentId={workspaceId}
          nextPlan={sp.plan === "BUSINESS" || sp.plan === "TEAM" ? sp.plan : ""}
          seats={sp.seats ?? "5"}
          workspaces={previews.map((row) => ({
            id: row.id,
            name: row.name,
            folderCount: row.folders.reduce((sum, folder) => sum + folder.folderCount, 0),
            taskCount: row.folders.reduce((sum, folder) => sum + folder.taskCount, 0),
          }))}
          undos={undos
            .filter((batch) => batch.kind === "workspace_nest" || batch.kind === "workspace_delete")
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
