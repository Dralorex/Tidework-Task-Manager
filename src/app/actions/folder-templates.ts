"use server";

import { RetryTransaction, withConflictRetry } from "@/lib/db-conflict";
import { folderChain } from "@/lib/folder-locks";
import { revalidatePath } from "next/cache";
import { isArchived } from "@/lib/archive";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  folderRowsToTree,
  getBuiltinTemplate,
  parseTemplateTree,
  serializeTemplateTree,
  type FolderTemplateNode,
} from "@/lib/folder-templates";
import {
  canEditContent,
  canManagePeople,
  requireMembership,
} from "@/lib/permissions";
import type { Prisma } from "@/generated/prisma/client";
import { loadMembershipFolderAccess } from "@/lib/folder-access";
import {
  canAccessFolder,
  canFolderPermission,
  inheritedChildAccess,
} from "@/lib/folder-permissions";
import type { ActionResult } from "@/app/actions/auth";

function revalidateWorkspace(workspaceId: string) {
  revalidatePath(`/app/w/${workspaceId}`);
}

async function createTree(
  db: Prisma.TransactionClient,
  workspaceId: string,
  nodes: FolderTemplateNode[],
  parentId: string | null,
  inherited: ReturnType<typeof inheritedChildAccess>,
) {
  for (const node of nodes) {
    const created = await db.folder.create({
      data: {
        workspaceId,
        parentId,
        name: node.name,
        // A template under a restricted folder must not open a way around it.
        ...(inherited && {
          hideFromUnauthorized: inherited.hideFromUnauthorized,
          alwaysAccessible: inherited.alwaysAccessible,
          requiredRoles: { create: inherited.grants },
        }),
      },
    });
    if (node.children?.length) {
      await createTree(db, workspaceId, node.children, created.id, inherited);
    }
  }
}

/**
 * The same bar as creating one folder here by hand: editors and above at the
 * top level, and folder admin under a parent, whatever the workspace role.
 */
/**
 * Hold everything that decides whether this person may add folders here, so
 * that none of it can change between the check and the commit: the workspace
 * (archive), their membership (removal, downgrade), the parent and every folder
 * above it (archive, move, access), and the grants and custom roles involved.
 */
async function lockApplyRights(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  parentId: string | null,
) {
  await tx.$executeRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId} FOR SHARE`;
  await tx.$executeRaw`SELECT id FROM "Membership" WHERE "workspaceId" = ${workspaceId} AND "userId" = ${userId} FOR SHARE`;

  if (parentId) {
    const chain = await folderChain(tx, workspaceId, parentId);
    for (const id of chain) {
      // The parent is written beside, so applies under it take turns.
      if (id === parentId) {
        await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${id} FOR UPDATE`;
      } else {
        await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${id} FOR SHARE`;
      }
    }
    // A move that landed while we waited means the wrong folders are held.
    const now = await folderChain(tx, workspaceId, parentId);
    if (now.join() !== chain.join()) throw new RetryTransaction("Folder moved.");
    await tx.$executeRaw`SELECT id FROM "FolderRole" WHERE "folderId" = ANY(${chain}) FOR SHARE`;
  }
  await tx.$executeRaw`SELECT mr.id FROM "MembershipRole" mr JOIN "Membership" m ON m.id = mr."membershipId" WHERE m."workspaceId" = ${workspaceId} AND m."userId" = ${userId} FOR SHARE OF mr`;
  await tx.$executeRaw`SELECT r.id FROM "WorkspaceRole" r JOIN "MembershipRole" mr ON mr."roleId" = r.id JOIN "Membership" m ON m.id = mr."membershipId" WHERE m."workspaceId" = ${workspaceId} AND m."userId" = ${userId} FOR SHARE OF r`;
}

async function templateTarget(
  db: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  parentId: string | null,
): Promise<
  | { ok: true; inherited: ReturnType<typeof inheritedChildAccess> }
  | { ok: false; error: string }
> {
  const membership = await db.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { id: true, role: true },
  });
  if (!membership) {
    return { ok: false, error: "Parent folder not found." };
  }
  if (!parentId && !canEditContent(membership.role)) {
    return { ok: false, error: "Members can’t apply folder templates." };
  }
  const workspace = await db.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
  });
  if (isArchived(workspace)) {
    return {
      ok: false,
      error: "This workspace is archived. Restore it to add folders.",
    };
  }
  if (!parentId) return { ok: true, inherited: null };

  const parent = await db.folder.findFirst({
    where: { id: parentId, workspaceId },
    include: { requiredRoles: true },
  });
  const access = await loadMembershipFolderAccess({
    workspaceId,
    membershipId: membership.id,
    membershipRole: membership.role,
    db,
  });
  const may = (permission: "view" | "admin") =>
    access.byId.has(parentId) &&
    canFolderPermission(parentId, access.byId, access.userRoleIds, permission, {
      membershipRole: access.membershipRole,
    });
  if (
    !parent ||
    !canAccessFolder(parentId, access.byId, access.userRoleIds, {
      membershipRole: access.membershipRole,
    }) ||
    !may("view")
  ) {
    return { ok: false, error: "Parent folder not found." };
  }
  if (isArchived(parent)) {
    return { ok: false, error: "That folder is archived. Restore it first." };
  }
  if (!may("admin")) return { ok: false, error: "You can’t manage this folder." };
  return { ok: true, inherited: inheritedChildAccess(parent) };
}

export async function applyFolderTemplateAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const templateId = String(formData.get("templateId") ?? "").trim();
  const parentRaw = String(formData.get("parentId") ?? "").trim();
  const parentId = parentRaw || null;

  await requireMembership(workspaceId, user.id);
  const early = await templateTarget(prisma, workspaceId, user.id, parentId);
  if (!early.ok) return early;

  let tree: FolderTemplateNode[] | null = null;
  const builtin = getBuiltinTemplate(templateId);
  if (builtin) {
    tree = builtin.tree;
  } else {
    const saved = await prisma.folderTemplate.findFirst({
      where: { id: templateId, workspaceId },
    });
    if (!saved) return { ok: false, error: "Template not found." };
    tree = parseTemplateTree(saved.treeJson);
  }

  if (!tree?.length) {
    return { ok: false, error: "That template has no folders." };
  }

  let result: ActionResult;
  try {
    result = await withConflictRetry(() => prisma.$transaction(
      async (tx): Promise<ActionResult> => {
        await lockApplyRights(tx, workspaceId, user.id, parentId);
        // Asked again under the locks: rights can change after the first look.
        const target = await templateTarget(tx, workspaceId, user.id, parentId);
        if (!target.ok) return target;
        await createTree(tx, workspaceId, tree, parentId, target.inherited);
        return { ok: true };
      },
      { timeout: 30_000, maxWait: 10_000 },
    ));
  } catch (error) {
    console.error("[folder-template:apply]", error);
    return { ok: false, error: "Could not apply that template. No folders were added." };
  }
  if (result.ok) revalidateWorkspace(workspaceId);
  return result;
}

export async function saveFolderTemplateAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const fromFolderRaw = String(formData.get("fromFolderId") ?? "").trim();
  const fromFolderId = fromFolderRaw || null;

  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can save templates." };
  }
  if (!name) return { ok: false, error: "Give the template a name." };

  const folders = await prisma.folder.findMany({
    where: { workspaceId, archivedAt: null },
    select: { id: true, name: true, parentId: true },
  });

  if (fromFolderId) {
    const root = folders.find((f) => f.id === fromFolderId);
    if (!root) return { ok: false, error: "Folder not found." };
  }

  const tree = folderRowsToTree(folders, fromFolderId);
  if (!tree.length) {
    return {
      ok: false,
      error: fromFolderId
        ? "That folder has no subfolders to save."
        : "Add folders before saving a template.",
    };
  }

  // When saving from a specific folder, include that folder as the root node
  const payload = fromFolderId
    ? [
        {
          name: folders.find((f) => f.id === fromFolderId)!.name,
          children: tree,
        },
      ]
    : tree;

  await prisma.folderTemplate.create({
    data: {
      workspaceId,
      name,
      treeJson: serializeTemplateTree(payload),
    },
  });

  revalidateWorkspace(workspaceId);
  return { ok: true };
}

export async function deleteFolderTemplateAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireUser();
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const templateId = String(formData.get("templateId") ?? "");

  const membership = await requireMembership(workspaceId, user.id);
  if (!canManagePeople(membership.role)) {
    return { ok: false, error: "Only owners and admins can delete templates." };
  }

  const existing = await prisma.folderTemplate.findFirst({
    where: { id: templateId, workspaceId },
  });
  if (!existing) return { ok: false, error: "Template not found." };

  await prisma.folderTemplate.delete({ where: { id: templateId } });
  revalidateWorkspace(workspaceId);
  return { ok: true };
}
