/** Deleting a custom role must take its access away, and never hand it to others. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { form, makeUser, mockNext, session } from "./test-support/server";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `roledel_${Date.now()}`;

describe("deleting a custom role", { skip: skipDb }, async () => {
  const { prisma } = await import("./db");
  const tasks = await import("../app/actions/tasks");
  const roles = await import("../app/actions/roles");

  type Person = Awaited<ReturnType<typeof makeUser>>;
  let owner: Person;
  let holder: Person;
  let peer: Person;
  let workspaceId = "";
  let count = 0;

  before(async () => {
    owner = await makeUser(stamp);
    holder = await makeUser(`${stamp}_holder`);
    peer = await makeUser(`${stamp}_peer`);
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId: owner.id,
        memberships: {
          create: [
            { userId: owner.id, role: "OWNER" },
            { userId: holder.id, role: "EDITOR" },
            { userId: peer.id, role: "EDITOR" },
          ],
        },
      },
    });
    workspaceId = workspace.id;
  });

  after(async () => {
    session.token = "";
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, holder.id, peer.id] } } });
    await prisma.$disconnect();
  });

  /** A folder restricted to one new role that only `holder` has. Not hidden. */
  async function restricted() {
    count += 1;
    const role = await prisma.workspaceRole.create({
      data: { workspaceId, name: `Only ${count}` },
    });
    const membership = await prisma.membership.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId, userId: holder.id } },
    });
    await prisma.membershipRole.create({
      data: { membershipId: membership.id, roleId: role.id },
    });
    const folder = await prisma.folder.create({
      data: {
        workspaceId,
        name: `Restricted ${count}`,
        requiredRoles: { create: { roleId: role.id, canView: true, canClaim: true } },
      },
    });
    const task = await prisma.task.create({
      data: { workspaceId, folderId: folder.id, name: `Job ${count}`, createdById: owner.id },
    });
    return { roleId: role.id, folderId: folder.id, taskId: task.id };
  }

  const claim = (taskId: string) =>
    tasks.claimTaskAction(null, form({ workspaceId, taskId }));

  async function deleteRole(roleId: string) {
    const caller = session.token;
    session.token = owner.token;
    const result = await roles.deleteWorkspaceRoleAction(null, form({ workspaceId, roleId }));
    session.token = caller;
    assert.equal(result.ok, true, result.ok ? "" : result.error);
  }

  it("leaves a folder whose only grant it was restricted, not open", async () => {
    const scene = await restricted();
    session.token = peer.token;
    assert.equal((await claim(scene.taskId)).ok, false, "peer starts without access");
    await deleteRole(scene.roleId);
    for (const person of [peer, holder]) {
      session.token = person.token;
      assert.equal((await claim(scene.taskId)).ok, false);
    }
    const task = await prisma.task.findUniqueOrThrow({ where: { id: scene.taskId } });
    assert.equal(task.assigneeId, null);
    session.token = owner.token;
    assert.equal((await claim(scene.taskId)).ok, true, "workspace admins still can");
  });

  it("rejects a write that was authorized before the role went away", async () => {
    const scene = await restricted();
    session.token = holder.token;
    const original = prisma.task.updateMany.bind(prisma.task);
    let deleted = false;
    // Delete the role after the claim has passed its checks, as it writes.
    prisma.task.updateMany = (async (args: Parameters<typeof original>[0]) => {
      prisma.task.updateMany = original;
      deleted = true;
      await deleteRole(scene.roleId);
      return original(args);
    }) as unknown as typeof prisma.task.updateMany;
    let result;
    try {
      result = await claim(scene.taskId);
    } finally {
      prisma.task.updateMany = original;
    }
    assert.equal(deleted, true);
    assert.equal(result.ok, false);
    const task = await prisma.task.findUniqueOrThrow({ where: { id: scene.taskId } });
    assert.equal(task.assigneeId, null);
  });
});
