"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateApprovalRequiredAction } from "@/app/actions/workspaces";

type ApprovalMember = {
  userId: string;
  label: string;
  role: string;
  mustSendApproval: boolean;
};

const ROLE_LABEL: Record<string, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  EDITOR: "Editor",
  MEMBER: "Member",
};

function selectedFromMembers(members: ApprovalMember[]) {
  return new Set(
    members.filter((member) => member.mustSendApproval).map((member) => member.userId),
  );
}

export function ApprovalRequiredSettings({
  workspaceId,
  members,
}: {
  workspaceId: string;
  members: ApprovalMember[];
}) {
  const router = useRouter();
  const membersKey = members
    .map((member) => `${member.userId}:${member.mustSendApproval ? "1" : "0"}`)
    .join("|");
  const [selected, setSelected] = useState(() => selectedFromMembers(members));
  const [syncedKey, setSyncedKey] = useState(membersKey);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  if (membersKey !== syncedKey) {
    setSyncedKey(membersKey);
    setSelected(selectedFromMembers(members));
  }

  function toggle(userId: string) {
    setSaved(false);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  function save() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("workspaceId", workspaceId);
      for (const member of members) fd.append("memberId", member.userId);
      for (const userId of selected) fd.append("mustSendApproval", userId);
      const result = await updateApprovalRequiredAction(null, fd);
      if (result && !result.ok) {
        setError(result.error);
        return;
      }
      setSaved(true);
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-base font-semibold text-[#0A3D45]">Approval</h2>
        <p className="mt-1 text-sm text-[#0A3D45]/70">
          Checked people must send claimed work for review. Admins and the owner
          finish in one step only while their box is unchecked. The owner can
          require approval for anyone, including admins and the owner.
        </p>
      </div>
      <ul className="space-y-2">
        {members.map((member) => {
          return (
            <li key={member.userId}>
              <label className="flex items-start gap-2 text-sm text-[#0A3D45]">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={selected.has(member.userId)}
                  disabled={pending}
                  onChange={() => toggle(member.userId)}
                />
                <span>
                  <span className="font-semibold">{member.label}</span>
                  <span className="text-[#0A3D45]/60">
                    {" "}
                    · {ROLE_LABEL[member.role] ?? member.role}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {error ? <p className="text-xs text-[#9b2f22]">{error}</p> : null}
      {saved ? <p className="text-xs text-[#0A3D45]/70">Saved.</p> : null}
      <button
        type="button"
        className="tide-btn-primary text-sm"
        disabled={pending}
        onClick={save}
      >
        {pending ? "Saving…" : "Save approval rules"}
      </button>
    </div>
  );
}
