import { redirect } from "next/navigation";
import { StartHereNewWorkspace } from "@/app/components/start-here-new-workspace";
import { WorkspaceBoard } from "@/app/components/workspace-board";
import { canViewArchived, isArchived } from "@/lib/archive";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  HIDDEN_TASK_NOTIFICATION_BODY,
  HIDDEN_TASK_NOTIFICATION_TITLE,
} from "@/lib/notification-task-copy";
import { taskCopyVisibility } from "@/lib/notification-visibility";
import { AppLink } from "@/app/components/app-link";
import { parseWorkspaceSort } from "@/lib/workspace-sort";

export const metadata = {
  title: "Workspaces",
  description: "Your Rowgon workspaces.",
};

export default async function AppHomePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const memberships = await prisma.membership.findMany({
    where: { userId: user.id },
    include: { workspace: true },
    orderBy: { createdAt: "desc" },
  });

  const visible = memberships.filter((m) =>
    canViewArchived(user.id, m.role, m.workspace),
  );
  const active = visible.filter((m) => !isArchived(m.workspace));
  const archived = visible.filter((m) => isArchived(m.workspace));

  const notifications = await prisma.notification.findMany({
    where: {
      userId: user.id,
      read: false,
      type: { notIn: ["CHAT_MESSAGE", "DM_REQUEST"] },
    },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  const { showTaskCopyByNotification } = await taskCopyVisibility(
    user.id,
    notifications,
  );
  const incoming = notifications.map((n) => {
    const show = showTaskCopyByNotification.get(n.id) === true;
    return {
      id: n.id,
      title: show ? n.title : HIDDEN_TASK_NOTIFICATION_TITLE,
      body: show ? n.body : HIDDEN_TASK_NOTIFICATION_BODY,
    };
  });

  const showStartHere = active.length === 0 && archived.length === 0;

  const workspaceList =
    active.length === 0 ? (
      <div className="tide-panel sm:col-span-2 lg:col-span-3 max-w-xl p-5 text-sm text-[#0A3D45]/70">
        No active workspaces. Archived ones are listed below if you still have
        access.
      </div>
    ) : (
      <WorkspaceBoard
        cards={active.map((m) => ({
          membershipId: m.id,
          workspaceId: m.workspaceId,
          name: m.workspace.name,
          role: m.role,
          lastVisitedAt: m.lastVisitedAt?.toISOString() ?? null,
          lastActivityAt: m.workspace.lastActivityAt?.toISOString() ?? null,
        }))}
        initialSort={parseWorkspaceSort(user.workspaceSortJson)}
      />
    );

  return (
    <main className="mx-auto max-w-6xl px-4 py-10">
      <StartHereNewWorkspace
        showStartHere={showStartHere}
        workspaceList={workspaceList}
      />

      {archived.length > 0 ? (
        <section className="mt-12">
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
            Archived
          </h2>
          <p className="mt-1 text-sm text-[#0A3D45]/60">
            Soft-deleted workspaces. History is kept; Admin+ can restore.
          </p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {archived.map((m) => (
              <AppLink
                key={m.id}
                href={`/app/w/${m.workspaceId}`}
                pending="sheen"
                className="tide-panel relative block p-5 opacity-90 transition hover:opacity-100"
              >
                <p className="font-[family-name:var(--font-display)] text-xl text-[#0A3D45]">
                  {m.workspace.name}
                </p>
                <p className="mt-2 text-xs uppercase tracking-wide text-[#0A3D45]/50">
                  Archived · {m.role.toLowerCase()}
                </p>
              </AppLink>
            ))}
          </div>
        </section>
      ) : null}

      {incoming.length > 0 ? (
        <section className="mt-12">
          <div className="flex items-end justify-between gap-3">
            <h2 className="font-[family-name:var(--font-display)] text-2xl text-[#0A3D45]">
              Incoming
            </h2>
            <AppLink
              href="/app/notifications"
              className="inline-flex items-center gap-1 text-sm font-semibold text-[#0A3D45] underline-offset-2 hover:underline"
              compactPending
            >
              View all
            </AppLink>
          </div>
          <ul className="mt-4 space-y-2">
            {incoming.map((n) => (
              <li key={n.id} className="tide-panel px-4 py-3 text-sm">
                <AppLink href="/app/notifications" pending="sheen" className="relative block rounded-md">
                  <span className="font-semibold text-[#0A3D45]">{n.title}</span>
                  <span className="text-[#0A3D45]/70"> — {n.body}</span>
                </AppLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
