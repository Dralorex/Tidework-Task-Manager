import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { SplitFoldersForm } from "@/app/components/split-folders-form";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
import { topLevelFolderPreview } from "@/lib/enterprise-workspaces";
import { isOwnerOnlyAction, requireMembership } from "@/lib/permissions";

export const metadata = {
  title: "Enterprise folders",
  description: "Split top-level folders into workspaces.",
};

export default async function EnterpriseSplitPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const membership = await requireMembership(workspaceId, user.id).catch(() => null);
  if (!membership) notFound();
  if (!isOwnerOnlyAction(membership.role)) redirect(`/app/w/${workspaceId}`);
  const ent = await getWorkspaceEntitlements(workspaceId);
  if (ent.plan !== "ENTERPRISE") redirect(`/app/w/${workspaceId}/billing`);

  const [workspace, folders] = await Promise.all([
    prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { name: true, organization: { select: { name: true, masterWorkspaceId: true } } },
    }),
    topLevelFolderPreview(workspaceId),
  ]);
  if (!workspace) notFound();

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link href={`/app/w/${workspaceId}`} className="text-sm text-[#0A3D45]/60 hover:underline">
        ← {workspace.name}
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Enterprise folders
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        {workspace.name} is the master workspace. Splitting a top-level folder makes a new workspace with that folder tree. The new workspace keeps the same people and shares this Enterprise plan and storage pool.
      </p>
      {workspace.organization?.masterWorkspaceId &&
      workspace.organization.masterWorkspaceId !== workspaceId ? (
        <p className="mt-3 text-sm text-[#0A3D45]">
          The master for this group is another workspace. Open that workspace to split folders.
        </p>
      ) : (
        <div className="mt-8">
          <SplitFoldersForm workspaceId={workspaceId} folders={folders} />
        </div>
      )}
      <p className="mt-6 text-sm">
        <Link href={`/app/w/${workspaceId}/enterprise/combine`} className="underline underline-offset-2">
          Combine workspaces when leaving Enterprise
        </Link>
      </p>
    </main>
  );
}
