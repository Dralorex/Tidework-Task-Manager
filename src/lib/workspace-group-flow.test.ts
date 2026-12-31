import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { canSeedTestDatabase } from "../../e2e/fixtures/guard";
import { form, makeUser, mockNext, mount, session } from "./test-support/server";

mockNext();
const skipDb = canSeedTestDatabase() ? false : "Needs a local or test-named database.";
const stamp = `groupflow_${Date.now()}`;

describe("workspace group membership flows", { skip: skipDb }, async () => {
  const { createElement } = await import("react");
  const { prisma } = await import("./db");
  type User = Awaited<ReturnType<typeof makeUser>>;
  let owner: User;
  let joiner: User;
  let other: User;
  let workspaceId = "";
  let groupId = "";

  const members = async (id = groupId) =>
    (await prisma.chatMember.findMany({ where: { groupId: id } })).map((m) => m.userId).sort();
  const ids = (...users: User[]) => users.map((user) => user.id).sort();

  before(async () => {
    owner = await makeUser(`${stamp}_owner`);
    joiner = await makeUser(`${stamp}_joiner`);
    other = await makeUser(`${stamp}_other`);
    workspaceId = (
      await prisma.workspace.create({
        data: {
          name: stamp,
          ownerId: owner.id,
          memberships: { create: { userId: owner.id, role: "OWNER" } },
        },
      })
    ).id;
  });

  after(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { username: { startsWith: stamp } } });
    await prisma.$disconnect();
  });

  it("puts every current member in a new group", async () => {
    const { createGroupChatAction } = await import("../app/actions/social");
    await prisma.membership.create({ data: { workspaceId, userId: other.id, role: "MEMBER" } });
    session.token = owner.token;
    // Success redirects to the new group.
    await assert.rejects(
      createGroupChatAction(null, form({ workspaceId, name: "Everyone" })),
      /NEXT_REDIRECT.*tab=workspace-groups/,
    );
    groupId = (await prisma.chatGroup.findFirstOrThrow({ where: { workspaceId } })).id;
    assert.deepEqual(await members(), ids(owner, other));
  });

  it("adds someone who accepts an invite, and drops leavers and removed members", async () => {
    const actions = await import("../app/actions/workspaces");
    await prisma.invite.create({
      data: {
        token: stamp,
        workspaceId,
        targetUsername: joiner.username,
        invitedById: owner.id,
        role: "MEMBER",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    session.token = joiner.token;
    await actions.acceptInviteAction(null, form({ token: stamp })).catch(redirected);
    assert.deepEqual(await members(), ids(owner, other, joiner));

    await actions.leaveWorkspaceAction(null, form({ workspaceId })).catch(redirected);
    assert.deepEqual(await members(), ids(owner, other));

    session.token = owner.token;
    await actions.kickMemberAction(null, form({ workspaceId, memberUserId: other.id }));
    assert.deepEqual(await members(), ids(owner));
  });

  it("repairs a stale roster when chat is opened, from the page or the floating list", async () => {
    await prisma.membership.create({ data: { workspaceId, userId: joiner.id, role: "MEMBER" } });
    session.token = joiner.token;
    const { default: ChatPage } = await import("../app/app/chat/page");
    const { loadFloatingChatListAction } = await import("../app/actions/floating-chat");
    for (const open of [
      () => ChatPage({ searchParams: Promise.resolve({}) }),
      () => loadFloatingChatListAction(),
    ]) {
      await prisma.chatMember.deleteMany({ where: { groupId, userId: joiner.id } });
      await open();
      assert.deepEqual(await members(), ids(owner, joiner));
    }
  });

  it("disables Create with the limit message and offers no friend picker", async () => {
    const { CreateWorkspaceGroupForm } = await import(
      "../app/components/create-workspace-group-form"
    );
    const view = await mount(
      createElement(CreateWorkspaceGroupForm, {
        workspaces: [{ id: "w", name: "Free one", groupChatCount: 1, maxGroupChats: 1 }],
      }),
    );
    try {
      if (!view.text().includes("Free workspaces include")) {
        await view.click("New workspace group (Admin+)▸");
      }
      assert.match(view.text(), /Free workspaces include 1 group chat/);
      assert.equal(view.button("Create workspace group").disabled, true);
      assert.equal(view.host.querySelector('input[type="checkbox"]'), null);
      assert.doesNotMatch(view.text(), /friend/i);
    } finally {
      await view.unmount();
    }
  });
});

function redirected(error: { digest?: string }) {
  if (!error.digest?.startsWith("NEXT_REDIRECT")) throw error;
}
