import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("server-only", {
  defaultExport: {},
  namedExports: {},
});

mock.module("next/navigation", {
  namedExports: {
    useRouter: () => ({ refresh: () => {}, push: () => {} }),
    redirect: (url: string) => {
      throw new Error(`REDIRECT:${url}`);
    },
  },
});

mock.module("next/cache", {
  namedExports: {
    revalidatePath: () => {},
    revalidateTag: () => {},
  },
});

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: () => undefined,
      set: () => {},
      delete: () => {},
    }),
    headers: async () => new Headers(),
  },
});

describe("omitted task permission props fail closed", () => {
  it("hides claim and complete when permission props are omitted", async () => {
    const { WorkspaceTaskRow } = await import(
      "../app/components/workspace-task-row"
    );
    const html = renderToStaticMarkup(
      createElement(WorkspaceTaskRow, {
        workspaceId: "ws",
        userId: "user-1",
        canEdit: true,
        isRoot: true,
        task: {
          id: "task-1",
          name: "Omitted props task",
          description: "",
          status: "CLAIMED",
          priority: "MEDIUM",
          dueDate: null,
          createdAt: new Date(),
          completedAt: null,
          folderId: "folder-1",
          assigneeId: "user-1",
          completionComment: null,
          lastUnclaimReason: null,
          lastUnclaimWorkNote: null,
          lastSendBackReason: null,
          recurrenceCadence: null,
          assignee: { id: "user-1", username: "user-1", nickname: null },
          lastUnclaimedBy: null,
          lastSentBackBy: null,
          folder: { id: "folder-1", name: "Open" },
          tags: [],
          checklistItems: [],
          activities: [],
        },
      }),
    );
    assert.equal(html.includes("Claim Task"), false);
    assert.equal(html.includes("Complete"), false);
    assert.equal(html.includes("Ready for review"), false);
  });
});
