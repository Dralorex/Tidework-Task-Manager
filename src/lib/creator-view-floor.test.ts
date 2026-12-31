/**
 * Under an alwaysAccessible folder, a creator with no grant may look and
 * nothing else, even on a task they claimed. A real grant still wins.
 */
import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { form, makeUser, mockNext, session } from "./test-support/server";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `floor_${Date.now()}`;

describe("alwaysAccessible is a view floor for the creator too", { skip: skipDb }, async () => {
  const { prisma } = await import("./db");
  const tasks = await import("../app/actions/tasks");
  const comments = await import("../app/actions/task-comments");
  const calendar = await import("../app/actions/calendar");
  const remainder = await import("../app/actions/plan-remainder");
  const templates = await import("../app/actions/folder-templates");

  type Person = Awaited<ReturnType<typeof makeUser>>;
  let owner: Person;
  let holder: Person;
  let outsider: Person;
  let workspaceId = "";
  let roleId = "";
  let openFolderId = "";
  let viewerRoleId = "";
  let count = 0;

  before(async () => {
    owner = await makeUser(stamp);
    holder = await makeUser(`${stamp}_holder`);
    outsider = await makeUser(`${stamp}_outsider`);
    const workspace = await prisma.workspace.create({
      data: {
        name: stamp,
        ownerId: owner.id,
        memberships: { create: { userId: owner.id, role: "OWNER" } },
      },
    });
    workspaceId = workspace.id;
    roleId = (await prisma.workspaceRole.create({ data: { workspaceId, name: "Insiders" } })).id;
    viewerRoleId = (await prisma.workspaceRole.create({ data: { workspaceId, name: "Viewers" } })).id;
    await prisma.membership.create({
      data: {
        workspaceId,
        userId: outsider.id,
        role: "EDITOR",
        customRoles: { create: { roleId: viewerRoleId } },
      },
    });
    await prisma.membership.create({
      data: { workspaceId, userId: holder.id, role: "EDITOR", customRoles: { create: { roleId } } },
    });
    openFolderId = (await prisma.folder.create({ data: { workspaceId, name: "Open" } })).id;
  });

  after(async () => {
    session.token = "";
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, holder.id, outsider.id] } } });
    await prisma.$disconnect();
  });

  const grants = () => ({
    create: { roleId, canView: true, canClaim: true, canReview: false, canAdmin: false },
  });

  type Target = { folderId: string; taskId: string; itemId: string; commentId: string; tagId: string };

  /** A task this person created, and by default holds, in a fresh folder. */
  async function scene(person: Person, nested: boolean, task: Record<string, unknown>) {
    count += 1;
    let folder = await prisma.folder.create({
      data: { workspaceId, name: `Floor ${count}`, alwaysAccessible: true, requiredRoles: grants() },
    });
    if (nested) {
      // An open subfolder would itself grant claim, so this one grants view only.
      folder = await prisma.folder.create({
        data: {
          workspaceId,
          parentId: folder.id,
          name: `Child ${count}`,
          requiredRoles: {
            create: [
              ...[grants().create],
              { roleId: viewerRoleId, canView: true, canClaim: false, canReview: false, canAdmin: false },
            ],
          },
        },
      });
    }
    const tag = await prisma.tag.create({
      data: { workspaceId, name: `tag-${count}`, isPublic: false, creatorId: person.id },
    });
    const row = await prisma.task.create({
      data: {
        workspaceId,
        folderId: folder.id,
        name: `Task ${count}`,
        createdById: person.id,
        status: "CLAIMED",
        assigneeId: person.id,
        tags: { create: { tagId: tag.id } },
        checklistItems: { create: { label: "step" } },
        activities: { create: { type: "note", message: "earlier", actorId: person.id } },
        comments: { create: { authorId: person.id, body: "mine" } },
        ...task,
      },
      include: { checklistItems: true, comments: true },
    });
    return {
      folderId: folder.id,
      taskId: row.id,
      itemId: row.checklistItems[0]!.id,
      commentId: row.comments[0]!.id,
      tagId: tag.id,
    };
  }

  const snapshot = async (t: Target) =>
    JSON.stringify(
      await prisma.task.findMany({
        where: { id: t.taskId },
        include: {
          comments: true,
          checklistItems: true,
          activities: true,
          tags: { orderBy: { tagId: "asc" } },
        },
      }),
    );

  const onTask = (extra: Record<string, string> = {}) => (t: Target) =>
    form({ workspaceId, taskId: t.taskId, ...extra });
  const action =
    (fn: (prev: null, data: FormData) => Promise<unknown>, data: (t: Target) => FormData) =>
    (t: Target) =>
      fn(null, data(t));

  const unclaimed = { status: "OPEN", assigneeId: null };
  const done = { status: "DONE", completedAt: new Date(), completedFromStatus: "CLAIMED" };

  const cases: Array<{
    name: string;
    run: (t: Target) => Promise<unknown>;
    task?: Record<string, unknown>;
  }> = [
    { name: "claim", task: unclaimed, run: action(tasks.claimTaskAction, onTask()) },
    { name: "assign", task: unclaimed, run: (t) => tasks.assignTaskAction(null, form({ workspaceId, taskId: t.taskId, assignTo: owner.id })) },
    { name: "unclaim", run: action(tasks.unclaimTaskAction, onTask({ reason: "busy" })) },
    { name: "force unclaim", run: action(tasks.forceUnclaimTaskAction, onTask({ reason: "busy" })) },
    { name: "complete own", run: action(tasks.completeOwnTaskAction, onTask()) },
    { name: "complete", run: action(tasks.completeTaskAction, onTask({ comment: "done" })) },
    { name: "update", run: action(tasks.updateTaskAction, onTask({ name: "Renamed", priority: "HIGH" })) },
    { name: "move to folder", run: (t) => tasks.moveTaskToFolderAction(null, form({ workspaceId, taskId: t.taskId, folderId: openFolderId })) },
    { name: "delete", run: action(tasks.deleteTaskAction, onTask()) },
    { name: "undo delete", task: { deletedAt: new Date() }, run: action(tasks.undoDeleteTaskAction, onTask()) },
    { name: "undo complete", task: done, run: action(tasks.undoCompleteTaskAction, onTask()) },
    { name: "reopen completed", task: done, run: action(tasks.reopenCompletedTaskAction, onTask()) },
    { name: "review", task: { status: "IN_REVIEW" }, run: action(tasks.reviewTaskAction, onTask({ decision: "approve" })) },
    { name: "add checklist item", run: action(tasks.addChecklistItemAction, onTask({ label: "more" })) },
    { name: "toggle checklist item", run: (t) => tasks.toggleChecklistItemAction(null, form({ workspaceId, taskId: t.taskId, itemId: t.itemId })) },
    { name: "add private tag", run: action(tasks.addPrivateTagAction, onTask({ name: "extra" })) },
    { name: "add public tag", run: action(tasks.addPublicTagAction, onTask({ name: "public" })) },
    { name: "remove private tag", run: (t) => tasks.removeTaskTagAction(null, form({ workspaceId, taskId: t.taskId, tagId: t.tagId })) },
    { name: "post comment", run: action(comments.postTaskCommentAction, onTask({ body: "hi" })) },
    { name: "edit own comment", run: (t) => comments.editTaskCommentAction(null, form({ commentId: t.commentId, body: "changed" })) },
    { name: "delete own comment", run: (t) => comments.deleteTaskCommentAction(null, form({ commentId: t.commentId })) },
    { name: "calendar move", task: { dueDate: new Date("2027-01-04T12:00:00Z") }, run: (t) => calendar.moveCalendarItemAction("task", t.taskId, "2027-01-05") },
    { name: "delete completed", task: done, run: (t) => remainder.deleteCompletedTasksAction(null, form({ workspaceId, folderId: t.folderId })) },
    { name: "delete completed history", task: done, run: (t) => remainder.deleteCompletedHistoryAction(null, form({ workspaceId, folderId: t.folderId })) },
  ];

  async function outcome(run: () => Promise<unknown>) {
    try {
      return (await run()) as { ok?: boolean; error?: string };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  for (const [where, nested] of [["folder", false], ["ancestor", true]] as const) {
    it(`a creator with no grant changes nothing (alwaysAccessible ${where})`, async () => {
      const got: string[] = [];
      for (const current of cases) {
        const target = await scene(outsider, nested, current.task ?? {});
        const before = await snapshot(target);
        session.token = outsider.token;
        const result = await outcome(() => current.run(target));
        const changed = (await snapshot(target)) !== before;
        if (changed || result.ok !== false) {
          got.push(`${current.name}: changed=${changed} ${JSON.stringify(result)}`);
        }
      }
      assert.deepEqual(got, []);
    });
  }

  it("a creator with review and admin grants gets the writes that need them", async () => {
    const needsMore = ["delete", "undo delete", "undo complete", "reopen completed", "review", "delete completed", "delete completed history"];
    const refused: string[] = [];
    for (const current of cases.filter((c) => needsMore.includes(c.name))) {
      const target = await scene(holder, false, current.task ?? {});
      await prisma.folderRole.updateMany({
        where: { folderId: target.folderId, roleId },
        data: { canReview: true, canAdmin: true },
      });
      const before = await snapshot(target);
      session.token = holder.token;
      const result = await outcome(() => current.run(target));
      if ((await snapshot(target)) === before) {
        refused.push(`${current.name}: ${JSON.stringify(result)}`);
      }
    }
    assert.deepEqual(refused, []);
  });

  it("a creator whose grant sits on an alwaysAccessible ancestor still gets the writes", async () => {
    const reviewerOnly = new Set(["delete", "undo delete", "undo complete", "reopen completed", "review", "delete completed", "delete completed history"]);
    const refused: string[] = [];
    for (const current of cases.filter((c) => !reviewerOnly.has(c.name))) {
      // The child folder carries the same claim grant, under the alwaysAccessible parent.
      const target = await scene(holder, true, current.task ?? {});
      await prisma.folderRole.updateMany({
        where: { folderId: target.folderId, roleId },
        data: { canClaim: true },
      });
      const before = await snapshot(target);
      session.token = holder.token;
      const result = await outcome(() => current.run(target));
      if ((await snapshot(target)) === before) {
        refused.push(`${current.name}: ${JSON.stringify(result)}`);
      }
    }
    assert.deepEqual(refused, []);
  });

  for (const [where, nested] of [["folder", false], ["ancestor", true]] as const) {
    it(`someone who deleted a task cannot restore it once the grant is gone (${where})`, async () => {
      for (const revoke of [false, true]) {
        const target = await scene(holder, nested, {
          deletedAt: new Date(),
          deletedById: holder.id,
        });
        if (revoke) {
          await prisma.folderRole.updateMany({
            where: { roleId, folderId: { in: (await prisma.folder.findMany({ where: { workspaceId }, select: { id: true } })).map((f) => f.id) } },
            data: { canClaim: false, canReview: false, canAdmin: false },
          });
        }
        session.token = holder.token;
        const result = await outcome(() => tasks.undoDeleteTaskAction(null, form({ workspaceId, taskId: target.taskId })));
        const row = await prisma.task.findUniqueOrThrow({ where: { id: target.taskId } });
        assert.equal(result.ok, !revoke, `${revoke ? "revoked" : "granted"}: ${JSON.stringify(result)}`);
        assert.equal(row.deletedAt === null, !revoke);
      }
    });
  }

  describe("folder templates", () => {
    const apply = (parentId: string, templateId: string) =>
      outcome(() => templates.applyFolderTemplateAction(null, form({ workspaceId, parentId, templateId })));

    async function setup(nested: boolean, canAdmin: boolean) {
      const target = await scene(holder, nested, {});
      await prisma.folderRole.updateMany({
        where: { folderId: target.folderId, roleId },
        data: { canClaim: true, canAdmin },
      });
      const saved = await prisma.folderTemplate.create({
        data: {
          workspaceId,
          name: `tpl-${count}`,
          treeJson: JSON.stringify([{ name: "Made", children: [{ name: "Deeper" }] }]),
        },
      });
      return { target, templateId: saved.id };
    }

    const made = (parentId: string) =>
      prisma.folder.findMany({
        where: { parentId },
        include: { requiredRoles: true, children: { include: { requiredRoles: true } } },
      });

    for (const [who, canAdmin] of [["a viewer", false], ["a claim holder", false]] as const) {
      it(`refuses ${who} without folder admin`, async () => {
        const { target, templateId } = await setup(false, canAdmin);
        session.token = who === "a viewer" ? outsider.token : holder.token;
        const result = await apply(target.folderId, templateId);
        assert.equal(result.ok, false);
        assert.equal((await made(target.folderId)).length, 0);
      });
    }

    it("gives the new folders the parent's restriction", async () => {
      const { target, templateId } = await setup(false, true);
      session.token = holder.token;
      const result = await apply(target.folderId, templateId);
      assert.equal(result.ok, true, JSON.stringify(result));
      const [child] = await made(target.folderId);
      for (const folder of [child!, child!.children[0]!]) {
        assert.equal(folder.alwaysAccessible, true);
        assert.equal(folder.hideFromUnauthorized, true);
        assert.deepEqual(
          folder.requiredRoles.map((row) => [row.roleId, row.canClaim, row.canAdmin]),
          [[roleId, true, true]],
        );
      }
      // The viewer can claim nothing in what the template made.
      const inside = await prisma.task.create({
        data: { workspaceId, folderId: child!.children[0]!.id, name: "Inside", createdById: owner.id },
      });
      session.token = outsider.token;
      const claim = await outcome(() => tasks.claimTaskAction(null, form({ workspaceId, taskId: inside.id })));
      assert.equal(claim.ok, false);
    });
    const savedTemplate = (name: string, tree: unknown) =>
      prisma.folderTemplate.create({
        data: { workspaceId, name: `${name}-${count}`, treeJson: JSON.stringify(tree) },
      });

    it("lets a member who holds folder admin apply it there, but not at the top", async () => {
      const { target, templateId } = await setup(false, true);
      await prisma.membership.update({
        where: { workspaceId_userId: { workspaceId, userId: holder.id } },
        data: { role: "MEMBER" },
      });
      try {
        session.token = holder.token;
        const top = await outcome(() =>
          templates.applyFolderTemplateAction(null, form({ workspaceId, templateId })),
        );
        assert.equal(top.ok, false, JSON.stringify(top));
        const under = await apply(target.folderId, templateId);
        assert.equal(under.ok, true, JSON.stringify(under));
        assert.equal((await made(target.folderId)).length, 1);
      } finally {
        await prisma.membership.update({
          where: { workspaceId_userId: { workspaceId, userId: holder.id } },
          data: { role: "EDITOR" },
        });
      }
    });

    it("under a restricted child of an always-accessible folder, only its admin gets in", async () => {
      const { target, templateId } = await setup(true, true);
      const child = await prisma.folder.findUniqueOrThrow({ where: { id: target.folderId } });
      // Access is the least of the folder and every folder above it.
      await prisma.folderRole.updateMany({
        where: { folderId: child.parentId!, roleId },
        data: { canClaim: true, canAdmin: true },
      });
      session.token = outsider.token;
      const refused = await apply(target.folderId, templateId);
      assert.equal(refused.ok, false, JSON.stringify(refused));
      assert.equal((await made(target.folderId)).length, 0);
      session.token = holder.token;
      const result = await apply(target.folderId, templateId);
      assert.equal(result.ok, true, JSON.stringify(result));
      const restriction = await prisma.folder.findUniqueOrThrow({
        where: { id: target.folderId },
        include: { requiredRoles: true },
      });
      const flags = (rows: Array<{ roleId: string; canView: boolean; canClaim: boolean; canAdmin: boolean }>) =>
        rows.map((row) => [row.roleId, row.canView, row.canClaim, row.canAdmin]).sort();
      const [first] = await made(target.folderId);
      for (const folder of [first!, first!.children[0]!]) {
        assert.equal(folder.hideFromUnauthorized, true);
        assert.deepEqual(flags(folder.requiredRoles), flags(restriction.requiredRoles));
      }
    });

    it("leaves nothing when one folder cannot be made, and makes one tree on retry", async () => {
      const { target } = await setup(false, true);
      // Postgres refuses a NUL in text, so the third folder fails for real.
      const broken = await savedTemplate("broken", [
        { name: "First", children: [{ name: "Second" }, { name: "Third\u0000" }] },
      ]);
      session.token = holder.token;
      const failed = await apply(target.folderId, broken.id);
      assert.equal(failed.ok, false, JSON.stringify(failed));
      assert.equal(await prisma.folder.count({ where: { workspaceId, name: { in: ["First", "Second"] } } }), 0);
      await prisma.folderTemplate.update({
        where: { id: broken.id },
        data: { treeJson: JSON.stringify([{ name: "First", children: [{ name: "Second" }] }]) },
      });
      const retried = await apply(target.folderId, broken.id);
      assert.equal(retried.ok, true, JSON.stringify(retried));
      assert.equal(await prisma.folder.count({ where: { workspaceId, name: { in: ["First", "Second"] } } }), 2);
      await prisma.folder.deleteMany({ where: { workspaceId, name: "Second" } });
      await prisma.folder.deleteMany({ where: { workspaceId, name: "First" } });
    });

    for (const change of ["the grant is withdrawn", "the folder is archived", "the person is removed"] as const) {
      it(`refuses when ${change} after the first check`, async () => {
        const { target, templateId } = await setup(false, true);
        session.token = holder.token;
        const holderRow = await prisma.membership.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId: holder.id } },
        });
        const lookup = prisma.folderTemplate.findFirst.bind(prisma.folderTemplate);
        let changed = false;
        prisma.folderTemplate.findFirst = (async (args: Parameters<typeof lookup>[0]) => {
          changed = true;
          if (change === "the grant is withdrawn") {
            await prisma.folderRole.updateMany({
              where: { folderId: target.folderId, roleId },
              data: { canAdmin: false },
            });
          } else if (change === "the folder is archived") {
            await prisma.folder.update({ where: { id: target.folderId }, data: { archivedAt: new Date() } });
          } else {
            await prisma.membership.delete({ where: { id: holderRow.id } });
          }
          return lookup(args);
        }) as unknown as typeof prisma.folderTemplate.findFirst;
        try {
          const result = await apply(target.folderId, templateId);
          assert.equal(changed, true);
          assert.equal(result.ok, false, JSON.stringify(result));
          assert.equal((await made(target.folderId)).length, 0);
        } finally {
          prisma.folderTemplate.findFirst = lookup as typeof prisma.folderTemplate.findFirst;
          if (change === "the person is removed") {
            await prisma.membership.create({
              data: { workspaceId, userId: holder.id, role: "EDITOR", customRoles: { create: { roleId } } },
            });
          }
        }
      });
    }
    type Change =
      | "their custom role is removed"
      | "the custom role is deleted"
      | "they are removed from the workspace"
      | "they are made a member"
      | "their grant on the folder above is withdrawn"
      | "the workspace is archived";

    /** A target only a temporary role opens, and the real action that revokes it. */
    async function revocable(change: Change) {
      const topLevel = change === "they are made a member";
      const temp = await prisma.workspaceRole.create({
        data: { workspaceId, name: `Temp ${++count}` },
      });
      const where = { workspaceId_userId: { workspaceId, userId: holder.id } };
      const membership = await prisma.membership.findUniqueOrThrow({ where });
      await prisma.membershipRole.create({
        data: { membershipId: membership.id, roleId: temp.id },
      });
      const full = { roleId: temp.id, canView: true, canClaim: true, canReview: true, canAdmin: true };
      const above = await prisma.folder.create({
        data: { workspaceId, name: `Above ${count}`, requiredRoles: { create: full } },
      });
      const parent = await prisma.folder.create({
        data: {
          workspaceId,
          parentId: above.id,
          name: `Under ${count}`,
          requiredRoles: { create: full },
        },
      });
      const { templateId } = await setup(false, true);
      const roles = await import("../app/actions/roles");
      const spaces = await import("../app/actions/workspaces");
      const fields: Record<Change, () => Promise<{ ok: boolean }>> = {
        "their custom role is removed": () =>
          roles.setMemberCustomRolesAction(null, form({ workspaceId, memberUserId: holder.id })),
        "the custom role is deleted": () =>
          roles.deleteWorkspaceRoleAction(null, form({ workspaceId, roleId: temp.id })),
        "they are removed from the workspace": () =>
          spaces.kickMemberAction(null, form({ workspaceId, memberUserId: holder.id })),
        "they are made a member": () =>
          spaces.updateMemberRoleAction(
            null,
            form({ workspaceId, memberUserId: holder.id, role: "MEMBER" }),
          ),
        // Taking access away asks "are you sure" first; answer as the owner would.
        "their grant on the folder above is withdrawn": async () => {
          const { updatedAt } = await prisma.folder.findUniqueOrThrow({ where: { id: above.id } });
          const fields = {
            workspaceId,
            folderId: above.id,
            roleId: temp.id,
            canView: "on",
            expectedUpdatedAt: updatedAt.toISOString(),
          };
          const first = await roles.setFolderRolePermissionsAction(null, form(fields));
          if (first.ok || !("confirmKey" in first)) return first;
          return roles.setFolderRolePermissionsAction(
            null,
            form({ ...fields, confirmRestrict: String(first.confirmKey) }),
          );
        },
        "the workspace is archived": () =>
          spaces.archiveWorkspaceAction(null, form({ workspaceId, visibility: "admins" })),
      };
      const revoke = async () => {
        session.token = owner.token;
        return outcome(fields[change]);
      };
      const run = () => {
        session.token = holder.token;
        return apply(topLevel ? "" : parent.id, templateId);
      };
      const created = () =>
        topLevel
          ? prisma.folder.count({ where: { workspaceId, parentId: null, name: "Made" } })
          : prisma.folder.count({ where: { parentId: parent.id } });
      const restore = async () => {
        await prisma.workspace.update({
          where: { id: workspaceId },
          data: { archivedAt: null },
        });
        await prisma.membership.upsert({
          where,
          create: { workspaceId, userId: holder.id, role: "EDITOR", customRoles: { create: { roleId } } },
          update: { role: "EDITOR" },
        });
        const row = await prisma.membership.findUniqueOrThrow({ where });
        await prisma.membershipRole.upsert({
          where: { membershipId_roleId: { membershipId: row.id, roleId } },
          create: { membershipId: row.id, roleId },
          update: {},
        });
        await prisma.workspaceRole.deleteMany({ where: { id: temp.id } });
        await prisma.folder.deleteMany({ where: { workspaceId, name: "Made" } });
        await prisma.folder.deleteMany({ where: { id: above.id } });
      };
      return { revoke, run, created, restore };
    }

    /** Stops a matching write until the returned release is called. */
    async function pauseInserts(
      table = "Folder",
      event = "INSERT",
      condition = "NEW.name = 'Made'",
    ) {
      await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_pause_made() RETURNS trigger AS $$
        BEGIN IF ${condition} THEN PERFORM pg_advisory_xact_lock(741852); END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW; END
        $$ LANGUAGE plpgsql`);
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_pause_made ON "${table}"`);
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER test_pause_made BEFORE ${event} ON "${table}" FOR EACH ROW EXECUTE FUNCTION test_pause_made()`,
      );
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let holding!: () => void;
      const held = new Promise<void>((resolve) => (holding = resolve));
      const holder = prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(741852)");
          holding();
          await released;
        },
        { timeout: 30_000 },
      );
      await held;
      const waiting = async () => {
        for (let i = 0; i < 200; i++) {
          const [row] = await prisma.$queryRawUnsafe<{ n: number }[]>(
            "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 741852 AND NOT granted",
          );
          if (row!.n > 0) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.fail("the apply never reached the insert");
      };
      return {
        waiting,
        async release() {
          release();
          await holder;
        },
        async remove() {
          await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_pause_made ON "${table}"`);
          await prisma.$executeRawUnsafe("DROP FUNCTION IF EXISTS test_pause_made()");
        },
      };
    }

    for (const change of [
      "their custom role is removed",
      "the custom role is deleted",
      "they are removed from the workspace",
      "they are made a member",
      "their grant on the folder above is withdrawn",
      "the workspace is archived",
    ] as const) {
      it(`refuses and creates nothing when ${change} after the first check`, async () => {
        const target = await revocable(change);
        const transaction = prisma.$transaction.bind(prisma);
        let revoked: unknown;
        prisma.$transaction = (async (...args: unknown[]) => {
          prisma.$transaction = transaction;
          revoked = await target.revoke();
          session.token = holder.token;
          return (transaction as (...a: unknown[]) => unknown)(...args);
        }) as typeof prisma.$transaction;
        try {
          const result = await target.run();
          assert.equal((revoked as { ok: boolean }).ok, true, JSON.stringify(revoked));
          assert.equal(result.ok, false, JSON.stringify(result));
          assert.equal(await target.created(), 0);
        } finally {
          prisma.$transaction = transaction;
          await target.restore();
        }
      });

      it(`makes it wait when ${change} while folders are being made`, async () => {
        const target = await revocable(change);
        const pause = await pauseInserts();
        let released = false;
        try {
          const applying = target.run();
          await pause.waiting();
          let done = false;
          const revoking = target.revoke().finally(() => (done = true));
          await new Promise((resolve) => setTimeout(resolve, 400));
          assert.equal(done, false, "the revocation committed during the apply");
          released = true;
          await pause.release();
          const [result, revoked] = [await applying, await revoking];
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.equal(revoked.ok, true, JSON.stringify(revoked));
          assert.equal(await target.created(), 1);
          // Once it has landed, the same person is refused.
          await prisma.folder.deleteMany({ where: { workspaceId, name: "Made" } });
          const again = await target.run();
          assert.equal(again.ok, false, JSON.stringify(again));
          assert.equal(await target.created(), 0);
        } finally {
          if (!released) await pause.release();
          await pause.remove();
          await target.restore();
        }
      });
    }

    const rowLockWaiter = async () => {
      for (let i = 0; i < 200; i++) {
        const [row] = await prisma.$queryRawUnsafe<{ n: number }[]>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event IN ('transactionid', 'tuple')",
        );
        if (row!.n > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail("nothing is waiting on a row");
    };

    it("waits for the folder above while holding nothing beneath it", async () => {
      const { templateId } = await setup(false, true);
      const above = await prisma.folder.create({ data: { workspaceId, name: `Top ${++count}` } });
      const parent = await prisma.folder.create({
        data: { workspaceId, parentId: above.id, name: `Low ${count}` },
      });
      session.token = owner.token;
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let holding!: () => void;
      const held = new Promise<void>((resolve) => (holding = resolve));
      // Someone locking top-down: the folder above first, then the one below.
      const writer = prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${above.id} FOR UPDATE`;
          holding();
          await released;
          await tx.$executeRaw`SELECT id FROM "Folder" WHERE id = ${parent.id} FOR UPDATE NOWAIT`;
        },
        { timeout: 30_000 },
      );
      await held;
      const applying = apply(parent.id, templateId);
      await rowLockWaiter();
      release();
      await writer;
      const result = await applying;
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(await prisma.folder.count({ where: { parentId: parent.id } }), 1);
      await prisma.folder.deleteMany({ where: { id: above.id } });
    });

    for (const [change, table, event] of [
      ["their grant on the folder above is withdrawn", "FolderRole", "INSERT OR UPDATE OR DELETE"],
      ["the custom role is deleted", "WorkspaceRole", "DELETE"],
    ] as const) {
      it(`lets an apply finish cleanly behind the lock when ${change}`, async () => {
        const target = await revocable(change);
        const pause = await pauseInserts(table, event, "true");
        const log = mock.method(console, "warn", () => {});
        let released = false;
        try {
          // The change goes first and holds the folder above.
          const revoking = target.revoke();
          await pause.waiting();
          const applying = target.run();
          await rowLockWaiter();
          released = true;
          await pause.release();
          const [revoked, result] = [await revoking, await applying];
          assert.equal(revoked.ok, true, JSON.stringify(revoked));
          assert.equal(result.ok, false, JSON.stringify(result));
          assert.doesNotMatch(JSON.stringify(result), /deadlock/i);
          assert.equal(await target.created(), 0);
          assert.equal(log.mock.callCount(), 0, "no conflict had to be retried");
        } finally {
          if (!released) await pause.release();
          log.mock.restore();
          await pause.remove();
          await target.restore();
        }
      });

      for (const times of ["once", "every time"] as const) {
        it(`${times === "once" ? "retries" : "reports cleanly"} a deadlock ${times} when ${change}`, async () => {
          const target = await revocable(change);
          await prisma.$executeRawUnsafe("DROP SEQUENCE IF EXISTS test_deadlocks");
          await prisma.$executeRawUnsafe("CREATE SEQUENCE test_deadlocks");
          await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_deadlock() RETURNS trigger AS $$
            BEGIN
              IF ${times === "once" ? "nextval('test_deadlocks') = 1" : "true"} THEN
                RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01';
              END IF;
              IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW;
            END $$ LANGUAGE plpgsql`);
          await prisma.$executeRawUnsafe(
            `CREATE TRIGGER test_deadlock BEFORE ${event} ON "${table}" FOR EACH ROW EXECUTE FUNCTION test_deadlock()`,
          );
          const warn = mock.method(console, "warn", () => {});
          const error = mock.method(console, "error", () => {});
          const grants = () =>
            prisma.folderRole.findMany({
              where: { folder: { workspaceId } },
              select: { folderId: true, roleId: true, canAdmin: true },
              orderBy: [{ folderId: "asc" }, { roleId: "asc" }],
            });
          try {
            const before = await grants();
            const revoked = (await target.revoke()) as { ok: boolean; error?: string };
            if (times === "once") {
              assert.equal(revoked.ok, true, JSON.stringify(revoked));
              assert.notDeepEqual(await grants(), before);
            } else {
              assert.equal(revoked.ok, false, JSON.stringify(revoked));
              assert.match(revoked.error!, /try again/);
              assert.deepEqual(await grants(), before);
              assert.equal(warn.mock.callCount(), 3, "three attempts, no more");
            }
          } finally {
            warn.mock.restore();
            error.mock.restore();
            await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_deadlock ON "${table}"`);
            await prisma.$executeRawUnsafe("DROP FUNCTION IF EXISTS test_deadlock()");
            await prisma.$executeRawUnsafe("DROP SEQUENCE IF EXISTS test_deadlocks");
            await target.restore();
          }
        });
      }
    }
  });

  it("a creator who holds a grant still gets the writes the grant allows", async () => {
    // These need review or folder-admin here, which a claim grant does not give.
    const reviewerOnly = new Set(["delete", "undo delete", "undo complete", "reopen completed", "review", "delete completed", "delete completed history"]);
    const refused: string[] = [];
    for (const current of cases.filter((c) => !reviewerOnly.has(c.name))) {
      const target = await scene(holder, false, current.task ?? {});
      const before = await snapshot(target);
      session.token = holder.token;
      const result = await outcome(() => current.run(target));
      if ((await snapshot(target)) === before) {
        refused.push(`${current.name}: ${JSON.stringify(result)}`);
      }
    }
    assert.deepEqual(refused, []);
  });
});
