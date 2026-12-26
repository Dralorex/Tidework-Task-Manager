import { setFolderPreviewAction } from "@/app/actions/roles";

export function FolderPreviewBar({
  workspaceId,
  members,
  previewUserId,
  previewLabel,
}: {
  workspaceId: string;
  members: { userId: string; label: string; role: string }[];
  previewUserId: string | null;
  previewLabel: string | null;
}) {
  return (
    <div className="mt-4 rounded-xl border border-[#0A3D45]/15 bg-[color:var(--panel-bg)] px-3 py-2.5">
      {previewUserId && previewLabel ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[color:var(--tide-deep)]">
          <p>
            Previewing as <span className="font-semibold">{previewLabel}</span>.
            Folders and tasks match what that member can view. Changes are off
            until you exit.
          </p>
          <form action={setFolderPreviewAction}>
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <button type="submit" className="tide-btn-secondary text-sm">
              Exit preview
            </button>
          </form>
        </div>
      ) : (
        <form
          action={setFolderPreviewAction}
          className="flex flex-wrap items-end gap-2"
        >
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs text-[color:var(--tide-deep)]/70">
            Preview as member
            <select
              name="memberUserId"
              className="tide-input text-sm"
              defaultValue=""
              required
            >
              <option value="" disabled>
                Choose a member
              </option>
              {members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.label} · {member.role}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="tide-btn-secondary text-sm">
            Preview
          </button>
        </form>
      )}
    </div>
  );
}
