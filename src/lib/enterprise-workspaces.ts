import "server-only";
import { prisma } from "@/lib/db";
import { undoExpiresAt } from "@/lib/undo";

export async function topLevelFolderPreview(workspaceId: string) {
  const folders = await prisma.folder.findMany({
    where: { workspaceId, archivedAt: null },
    select: { id: true, parentId: true, name: true },
  });
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.parentId) continue;
    const list = children.get(folder.parentId) ?? [];
    list.push(folder.id);
    children.set(folder.parentId, list);
  }
  const treeIds = (rootId: string) => {
    const ids: string[] = [];
    const walk = (id: string) => {
      ids.push(id);
      for (const child of children.get(id) ?? []) walk(child);
    };
    walk(rootId);
    return ids;
  };
  const roots = folders.filter((folder) => !folder.parentId);
  const taskCounts = await prisma.task.groupBy({
    by: ["folderId"],
    where: { workspaceId, deletedAt: null },
    _count: { _all: true },
  });
  const countByFolder = new Map(taskCounts.map((row) => [row.folderId, row._count._all]));
  return roots.map((root) => {
    const ids = treeIds(root.id);
    const taskCount = ids.reduce((sum, id) => sum + (countByFolder.get(id) ?? 0), 0);
    return {
      id: root.id,
      name: root.name,
      folderCount: ids.length,
      taskCount,
    };
  });
}

async function ensureMaster(workspaceId: string, name: string) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { organizationId: true, organization: true },
  });
  if (!workspace) throw new Error("Workspace not found.");
  if (workspace.organizationId && workspace.organization) {
    if (workspace.organization.masterWorkspaceId !== workspaceId) {
      await prisma.organization.update({
        where: { id: workspace.organizationId },
        data: { masterWorkspaceId: workspaceId, name },
      });
    }
    return workspace.organizationId;
  }
  const org = await prisma.organization.create({
    data: { name, masterWorkspaceId: workspaceId },
  });
  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { organizationId: org.id },
  });
  return org.id;
}

function collectTree(rootId: string, children: Map<string, string[]>) {
  const ids: string[] = [];
  const walk = (id: string) => {
    ids.push(id);
    for (const child of children.get(id) ?? []) walk(child);
  };
  walk(rootId);
  return ids;
}

export async function splitTopLevelFolders(opts: {
  workspaceId: string;
  folderIds: string[];
  actorId: string;
}) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: opts.workspaceId },
    include: { owner: true },
  });
  if (!workspace) return { ok: false as const, error: "Workspace not found." };
  const folders = await prisma.folder.findMany({
    where: { workspaceId: opts.workspaceId },
    select: { id: true, parentId: true, name: true },
  });
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.parentId) continue;
    const list = children.get(folder.parentId) ?? [];
    list.push(folder.id);
    children.set(folder.parentId, list);
  }
  const chosen = folders.filter(
    (folder) => !folder.parentId && opts.folderIds.includes(folder.id),
  );
  if (chosen.length === 0) {
    return { ok: false as const, error: "Pick at least one top-level folder." };
  }
  const orgId = await ensureMaster(opts.workspaceId, workspace.name);
  const memberships = await prisma.membership.findMany({
    where: { workspaceId: opts.workspaceId },
    include: { customRoles: true },
  });
  const roles = await prisma.workspaceRole.findMany({
    where: { workspaceId: opts.workspaceId },
  });
  const createdNames: string[] = [];
  for (const root of chosen) {
    const ids = collectTree(root.id, children);
    const child = await prisma.workspace.create({
      data: {
        name: root.name,
        ownerId: workspace.ownerId,
        organizationId: orgId,
      },
    });
    const roleMap = new Map<string, string>();
    for (const role of roles) {
      const copy = await prisma.workspaceRole.create({
        data: {
          workspaceId: child.id,
          name: role.name,
          hideFolders: role.hideFolders,
        },
      });
      roleMap.set(role.id, copy.id);
    }
    for (const membership of memberships) {
      const copy = await prisma.membership.create({
        data: {
          workspaceId: child.id,
          userId: membership.userId,
          role: membership.role,
          mustSendApproval: membership.mustSendApproval,
        },
      });
      const links = membership.customRoles
        .map((link) => roleMap.get(link.roleId))
        .filter((id): id is string => Boolean(id));
      if (links.length > 0) {
        await prisma.membershipRole.createMany({
          data: links.map((roleId) => ({ membershipId: copy.id, roleId })),
        });
      }
    }
    await prisma.folder.updateMany({
      where: { id: { in: ids } },
      data: { workspaceId: child.id },
    });
    await prisma.task.updateMany({
      where: { folderId: { in: ids } },
      data: { workspaceId: child.id },
    });
    const folderRoles = await prisma.folderRole.findMany({
      where: { folderId: { in: ids } },
    });
    for (const link of folderRoles) {
      const nextRole = roleMap.get(link.roleId);
      if (!nextRole) continue;
      await prisma.folderRole.update({
        where: { id: link.id },
        data: { roleId: nextRole },
      });
    }
    createdNames.push(child.name);
  }
  return {
    ok: true as const,
    message: `Split ${createdNames.join(", ")} into their own workspaces under ${workspace.name}. They share this Enterprise plan and storage pool.`,
    actorId: opts.actorId,
  };
}

export async function siblingWorkspaces(workspaceId: string) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { organizationId: true },
  });
  if (!workspace?.organizationId) return [];
  return prisma.workspace.findMany({
    where: {
      organizationId: workspace.organizationId,
      pendingDeleteAt: null,
    },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

export async function nestWorkspaceIntoShell(opts: {
  shellId: string;
  sourceId: string;
  actorId: string;
}) {
  if (opts.shellId === opts.sourceId) {
    return { ok: false as const, error: "Pick a different workspace to nest." };
  }
  const [shell, source] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: opts.shellId } }),
    prisma.workspace.findUnique({ where: { id: opts.sourceId } }),
  ]);
  if (!shell || !source) return { ok: false as const, error: "Workspace not found." };
  if (!shell.organizationId || shell.organizationId !== source.organizationId) {
    return { ok: false as const, error: "Those workspaces are not in the same Enterprise group." };
  }
  const roots = await prisma.folder.findMany({
    where: { workspaceId: opts.sourceId, parentId: null },
    select: { id: true },
  });
  const wrapper = await prisma.folder.create({
    data: { workspaceId: opts.shellId, name: source.name },
  });
  const allFolders = await prisma.folder.findMany({
    where: { workspaceId: opts.sourceId },
    select: { id: true },
  });
  const folderIds = allFolders.map((folder) => folder.id);
  if (folderIds.length > 0) {
    await prisma.folder.updateMany({
      where: { id: { in: roots.map((folder) => folder.id) } },
      data: { parentId: wrapper.id, workspaceId: opts.shellId },
    });
    await prisma.folder.updateMany({
      where: { id: { in: folderIds } },
      data: { workspaceId: opts.shellId },
    });
    await prisma.task.updateMany({
      where: { workspaceId: opts.sourceId },
      data: { workspaceId: opts.shellId },
    });
  }
  const now = new Date();
  await prisma.workspace.update({
    where: { id: opts.sourceId },
    data: { pendingDeleteAt: now },
  });
  await prisma.undoBatch.create({
    data: {
      workspaceId: opts.shellId,
      actorId: opts.actorId,
      kind: "workspace_nest",
      label: `Nested ${source.name}`,
      payload: JSON.stringify({
        sourceId: opts.sourceId,
        shellId: opts.shellId,
        wrapperId: wrapper.id,
        folderIds,
        rootIds: roots.map((folder) => folder.id),
      }),
      expiresAt: undoExpiresAt(now),
    },
  });
  return {
    ok: true as const,
    message: `${source.name} is nested under a folder in ${shell.name}. Undo is available for 3 days.`,
  };
}

export async function scheduleWorkspaceDelete(opts: {
  workspaceId: string;
  typedName: string;
  actorId: string;
}) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: opts.workspaceId },
  });
  if (!workspace) return { ok: false as const, error: "Workspace not found." };
  if (opts.typedName.trim() !== workspace.name) {
    return { ok: false as const, error: "Type the workspace name exactly." };
  }
  const now = new Date();
  await prisma.workspace.update({
    where: { id: opts.workspaceId },
    data: { pendingDeleteAt: now },
  });
  await prisma.undoBatch.create({
    data: {
      workspaceId: opts.workspaceId,
      actorId: opts.actorId,
      kind: "workspace_delete",
      label: `Delete ${workspace.name}`,
      payload: JSON.stringify({ workspaceId: opts.workspaceId }),
      expiresAt: undoExpiresAt(now),
    },
  });
  return {
    ok: true as const,
    message: `${workspace.name} will be deleted in 3 days unless you undo it.`,
  };
}

export async function undoWorkspaceNest(payload: string) {
  const parsed = JSON.parse(payload) as {
    sourceId: string;
    wrapperId: string;
    folderIds: string[];
    rootIds: string[];
  };
  if (parsed.folderIds.length > 0) {
    await prisma.folder.updateMany({
      where: { id: { in: parsed.rootIds } },
      data: { parentId: null, workspaceId: parsed.sourceId },
    });
    await prisma.folder.updateMany({
      where: { id: { in: parsed.folderIds } },
      data: { workspaceId: parsed.sourceId },
    });
    await prisma.task.updateMany({
      where: { folderId: { in: parsed.folderIds } },
      data: { workspaceId: parsed.sourceId },
    });
  }
  await prisma.folder.delete({ where: { id: parsed.wrapperId } }).catch(() => null);
  await prisma.workspace.update({
    where: { id: parsed.sourceId },
    data: { pendingDeleteAt: null },
  });
}

export async function undoWorkspaceDelete(payload: string) {
  const parsed = JSON.parse(payload) as { workspaceId: string };
  await prisma.workspace.update({
    where: { id: parsed.workspaceId },
    data: { pendingDeleteAt: null },
  });
}

export async function purgeExpiredWorkspaceDeletes() {
  const cutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  const due = await prisma.workspace.findMany({
    where: { pendingDeleteAt: { lte: cutoff } },
    select: { id: true },
  });
  if (due.length === 0) return 0;
  await prisma.workspace.deleteMany({ where: { id: { in: due.map((row) => row.id) } } });
  return due.length;
}
