"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  parseWorkspaceSort,
  type WorkspaceSortState,
} from "@/lib/workspace-sort";

export async function saveWorkspaceSortAction(input: WorkspaceSortState) {
  const user = await requireUser();
  const next = parseWorkspaceSort(JSON.stringify(input));
  await prisma.user.update({
    where: { id: user.id },
    data: { workspaceSortJson: JSON.stringify(next) },
  });
  revalidatePath("/app");
  return { ok: true as const };
}
