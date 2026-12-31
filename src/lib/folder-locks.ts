import type { Prisma } from "@/generated/prisma/client";

/**
 * Lock order shared by everything that holds more than one of these:
 * workspace, memberships, folders from the top down, folder grants, custom
 * roles. Two writers that follow it wait for each other instead of deadlocking.
 */
async function foldersTopDown(tx: Prisma.TransactionClient, workspaceId: string) {
  const folders = await tx.folder.findMany({
    where: { workspaceId },
    select: { id: true, parentId: true },
  });
  const parentOf = new Map(folders.map((f) => [f.id, f.parentId]));
  const chain = (id: string) => {
    const above: string[] = [];
    for (let at: string | null = id; at && !above.includes(at); at = parentOf.get(at) ?? null) {
      above.unshift(at);
    }
    return above;
  };
  return { parentOf, chain };
}

/** A folder and everything above it, top first. */
export async function folderChain(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  folderId: string,
) {
  const { parentOf, chain } = await foldersTopDown(tx, workspaceId);
  return parentOf.has(folderId) ? chain(folderId) : [];
}

/** The given folders, ordered so that no folder comes before one above it. */
export async function orderTopDown(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  ids: string[],
) {
  const { chain } = await foldersTopDown(tx, workspaceId);
  const depth = new Map(ids.map((id) => [id, chain(id).length]));
  return [...ids].sort((a, b) => depth.get(a)! - depth.get(b)! || a.localeCompare(b));
}
