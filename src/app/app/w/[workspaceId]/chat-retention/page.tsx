import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChatRetentionForm } from "@/app/components/chat-retention-form";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parseChatRetention } from "@/lib/chat-retention";
import { canManagePeople, requireMembership } from "@/lib/permissions";

export const metadata = {
  title: "Chat retention",
  description: "How long workspace chat is kept.",
};

export default async function ChatRetentionPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const membership = await requireMembership(workspaceId, user.id).catch(() => null);
  if (!membership) notFound();
  if (!canManagePeople(membership.role)) redirect(`/app/w/${workspaceId}`);
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { name: true, chatRetention: true },
  });
  if (!workspace) notFound();

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link href={`/app/w/${workspaceId}`} className="text-sm text-[#0A3D45]/60 hover:underline">
        ← {workspace.name}
      </Link>
      <h1 className="mt-2 font-[family-name:var(--font-display)] text-4xl text-[#0A3D45]">
        Chat retention
      </h1>
      <p className="mt-2 text-sm text-[#0A3D45]/70">
        Choose how long workspace chat is kept, including side chats. Manual keeps messages until someone deletes them. A daily sweep removes anything older than the time you pick. That sweep cannot be undone.
      </p>
      <div className="mt-8">
        <ChatRetentionForm
          workspaceId={workspaceId}
          current={parseChatRetention(workspace.chatRetention) ?? "manual"}
        />
      </div>
    </main>
  );
}
