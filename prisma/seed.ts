import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaClient } from "../src/generated/prisma/client";
import { getDatabaseUrl } from "../src/lib/db-url";
import { createPrismaAdapter } from "../src/lib/prisma-adapter";

async function main() {
  const prisma = new PrismaClient({
    adapter: createPrismaAdapter(getDatabaseUrl()),
  });
  try {
    await seedDemo(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

async function seedDemo(prisma: PrismaClient) {

  const passwordHash = await bcrypt.hash("password123", 12);
  const user = await prisma.user.upsert({
    where: { username: "rowgon_demo" },
    update: { passwordHash },
    create: {
      username: "rowgon_demo",
      passwordHash,
      email: "demo@rowgon.com",
    },
  });

  let workspace = await prisma.workspace.findFirst({
    where: { name: "Studio Sprint", ownerId: user.id },
  });
  if (!workspace) {
    workspace = await prisma.workspace.create({
      data: {
        name: "Studio Sprint",
        ownerId: user.id,
        memberships: { create: { userId: user.id, role: "OWNER" } },
      },
    });
  }

  let folder = await prisma.folder.findFirst({
    where: { workspaceId: workspace.id, name: "Launch" },
  });
  if (!folder) {
    folder = await prisma.folder.create({
      data: { workspaceId: workspace.id, name: "Launch" },
    });
  }

  const existingTask = await prisma.task.findFirst({
    where: { workspaceId: workspace.id, folderId: folder.id, name: "Ship landing page" },
  });
  if (!existingTask) {
    await prisma.task.create({
      data: {
        workspaceId: workspace.id,
        folderId: folder.id,
        name: "Ship landing page",
        description: "Polish hero, signup, and workspace shell.",
        priority: "HIGH",
        dueDate: new Date(Date.now() + 1000 * 60 * 60 * 24 * 3),
        createdById: user.id,
      },
    });
  }

  console.log("Seeded demo user rowgon_demo / password123");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
