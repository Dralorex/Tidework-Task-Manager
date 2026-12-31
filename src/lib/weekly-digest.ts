import { prisma } from "@/lib/db";
import { contactFooter, emailPreferencesUrl } from "@/lib/email-templates";
import { getAppBaseUrl } from "@/lib/mail";
import {
  filterTasksByFolderPermission,
  filterTasksByFolderView,
  loadMembershipFolderAccess,
} from "@/lib/folder-access";
import {
  capDigestBucket,
  DIGEST_BUCKET_CAP,
  DIGEST_MAX_PAGES,
  DIGEST_PAGE_SIZE,
  digestBucketsFilled,
} from "@/lib/digest-bounds";
import { isArchived } from "@/lib/archive";
import {
  addCalendarDays,
  formatDateOnly,
  zonedDayKey,
} from "@/lib/calendar-date";
import { digestDueBucket } from "@/lib/digest-days";
import { resolveUserTimeZone } from "@/lib/user-timezone";

export type DigestTaskLine = {
  id: string;
  name: string;
  workspaceName: string;
  workspaceId: string;
  folderId: string;
  dueLabel: string | null;
  status: string;
};

export type WeeklyDigestPayload = {
  username: string;
  weekLabel: string;
  overdue: DigestTaskLine[];
  dueSoon: DigestTaskLine[];
  inReview: DigestTaskLine[];
  claimedOpen: DigestTaskLine[];
  truncated: {
    overdue: boolean;
    dueSoon: boolean;
    inReview: boolean;
    claimedOpen: boolean;
  };
};

function escapeHtml(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function toLine(task: {
  id: string;
  name: string;
  status: string;
  dueDate: Date | null;
  folderId: string;
  workspace: { id: string; name: string };
}): DigestTaskLine {
  return {
    id: task.id,
    name: task.name,
    workspaceName: task.workspace.name,
    workspaceId: task.workspace.id,
    folderId: task.folderId,
    dueLabel: task.dueDate ? formatDateOnly(task.dueDate, "short") : null,
    status: task.status,
  };
}

export async function buildWeeklyDigest(
  userId: string,
): Promise<WeeklyDigestPayload | null> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return null;

  const now = new Date();
  const timeZone = await resolveUserTimeZone(user.timeZone);
  const todayKey = zonedDayKey(now, timeZone);
  const weekEndKey = addCalendarDays(todayKey, 7);

  const memberships = await prisma.membership.findMany({
    where: {
      userId,
      workspace: { archivedAt: null },
    },
    include: { workspace: true },
  });
  if (memberships.length === 0) {
    return {
      username: user.username,
      weekLabel: `${formatDateOnly(todayKey, "short")} – ${formatDateOnly(weekEndKey, "short")}`,
      overdue: [],
      dueSoon: [],
      inReview: [],
      claimedOpen: [],
      truncated: {
        overdue: false,
        dueSoon: false,
        inReview: false,
        claimedOpen: false,
      },
    };
  }

  const workspaceIds = memberships.map((m) => m.workspaceId);
  const accessibleFolderIds = new Set<string>();
  await Promise.all(
    memberships.map(async (membership) => {
      const access = await loadMembershipFolderAccess({
        workspaceId: membership.workspaceId,
        membershipId: membership.id,
        membershipRole: membership.role,
      });
      for (const folderId of access.accessibleFolderIds) {
        accessibleFolderIds.add(folderId);
      }
    }),
  );

  const overdue: DigestTaskLine[] = [];
  const dueSoon: DigestTaskLine[] = [];
  const claimedOpen: DigestTaskLine[] = [];
  const inReview: DigestTaskLine[] = [];
  const reviewIds = new Set<string>();
  const overdueIds = new Set<string>();
  const dueSoonIds = new Set<string>();
  const claimedIds = new Set<string>();
  let skip = 0;
  let pages = 0;
  let exhausted = accessibleFolderIds.size === 0;

  while (
    !exhausted &&
    pages < DIGEST_MAX_PAGES &&
    !digestBucketsFilled({ overdue, dueSoon, inReview, claimedOpen })
  ) {
    const rawPage = await prisma.task.findMany({
      where: {
        workspaceId: { in: workspaceIds },
        folderId: { in: [...accessibleFolderIds] },
        status: { not: "DONE" },
        deletedAt: null,
        folder: { archivedAt: null },
        workspace: { archivedAt: null },
      },
      include: { workspace: true },
      orderBy: [{ dueDate: "asc" }, { name: "asc" }, { id: "asc" }],
      skip,
      take: DIGEST_PAGE_SIZE,
    });
    const page = await filterTasksByFolderView(userId, rawPage);
    pages += 1;
    skip += DIGEST_PAGE_SIZE;
    if (rawPage.length < DIGEST_PAGE_SIZE) exhausted = true;

    const reviewTasks = await filterTasksByFolderPermission(
      userId,
      page.filter((task) => task.status === "IN_REVIEW"),
      "review",
    );
    for (const task of reviewTasks) {
      if (reviewIds.has(task.id)) continue;
      inReview.push(toLine(task));
      reviewIds.add(task.id);
    }

    for (const task of page) {
      if (isArchived(task.workspace)) continue;
      const line = toLine(task);
      const mine = task.assigneeId === userId;
      const bucket = digestDueBucket(
        task.dueDate,
        task.status,
        todayKey,
        weekEndKey,
      );
      if (bucket === "overdue" && !overdueIds.has(task.id)) {
        overdue.push(line);
        overdueIds.add(task.id);
      } else if (bucket === "dueSoon" && !dueSoonIds.has(task.id)) {
        dueSoon.push(line);
        dueSoonIds.add(task.id);
      }
      if (
        mine &&
        (task.status === "CLAIMED" || task.status === "OPEN") &&
        !claimedIds.has(task.id)
      ) {
        claimedOpen.push(line);
        claimedIds.add(task.id);
      }
      if (mine && task.status === "IN_REVIEW" && !reviewIds.has(task.id)) {
        inReview.push(line);
        reviewIds.add(task.id);
      }
    }
  }

  const overdueCap = capDigestBucket(overdue, DIGEST_BUCKET_CAP);
  const dueSoonCap = capDigestBucket(dueSoon, DIGEST_BUCKET_CAP);
  const inReviewCap = capDigestBucket(inReview, DIGEST_BUCKET_CAP);
  const claimedCap = capDigestBucket(claimedOpen, DIGEST_BUCKET_CAP);
  const scanCapped = !exhausted && pages >= DIGEST_MAX_PAGES;

  return {
    username: user.username,
    weekLabel: `${formatDateOnly(todayKey, "short")} – ${formatDateOnly(weekEndKey, "short")}`,
    overdue: overdueCap.items,
    dueSoon: dueSoonCap.items,
    inReview: inReviewCap.items,
    claimedOpen: claimedCap.items,
    truncated: {
      overdue: overdueCap.truncated || scanCapped,
      dueSoon: dueSoonCap.truncated || scanCapped,
      inReview: inReviewCap.truncated || scanCapped,
      claimedOpen: claimedCap.truncated || scanCapped,
    },
  };
}

const DIGEST_BARS = [
  { key: "overdue", label: "Overdue", color: "#E85D4C" },
  { key: "dueSoon", label: "Due soon", color: "#C4A35A" },
  { key: "inReview", label: "Needs review", color: "#0A3D45" },
  { key: "claimedOpen", label: "Claimed", color: "#1F7A8C" },
] as const;

export function digestBarCounts(payload: WeeklyDigestPayload) {
  return DIGEST_BARS.map((bar) => ({
    ...bar,
    count: payload[bar.key].length,
  }));
}

export function digestBarsHtml(payload: WeeklyDigestPayload) {
  const bars = digestBarCounts(payload);
  const max = Math.max(1, ...bars.map((bar) => bar.count));
  return bars
    .map((bar) => {
      const width = Math.round((bar.count / max) * 100);
      return `<p style="margin:10px 0 4px;font-size:13px;color:#0A3D45;">${bar.label} · ${bar.count}</p>
<div style="background:rgba(10,61,69,0.08);border-radius:999px;height:10px;overflow:hidden;">
  <div style="width:${width}%;background:${bar.color};height:10px;border-radius:999px;"></div>
</div>`;
    })
    .join("");
}

function listHtml(
  title: string,
  items: DigestTaskLine[],
  base: string,
  truncated = false,
) {
  if (items.length === 0 && !truncated) return "";
  const rows = items
    .map((t) => {
      const href = `${base}/app/w/${t.workspaceId}?folder=${t.folderId}`;
      const due = t.dueLabel ? ` · due ${escapeHtml(t.dueLabel)}` : "";
      return `<li style="margin:0 0 8px;">
        <a href="${href}" style="color:#0A3D45;font-weight:600;text-decoration:none;">${escapeHtml(t.name)}</a>
        <span style="color:rgba(10,61,69,0.6);font-size:13px;"> — ${escapeHtml(t.workspaceName)}${due}</span>
      </li>`;
    })
    .join("");
  const notice = truncated
    ? `<p style="margin:0 0 8px;font-size:13px;color:rgba(10,61,69,0.7);">Showing first ${items.length}.</p>`
    : "";
  return `<h2 style="margin:20px 0 8px;font-size:16px;color:#0A3D45;">${title}</h2>${notice}<ul style="margin:0;padding-left:18px;">${rows}</ul>`;
}

function listText(
  title: string,
  items: DigestTaskLine[],
  base: string,
  truncated = false,
) {
  if (items.length === 0 && !truncated) return "";
  const rows = items
    .map((t) => {
      const href = `${base}/app/w/${t.workspaceId}?folder=${t.folderId}`;
      const due = t.dueLabel ? ` (due ${t.dueLabel})` : "";
      return `- ${t.name} · ${t.workspaceName}${due}\n  ${href}`;
    })
    .join("\n");
  const notice = truncated ? `Showing first ${items.length}.\n` : "";
  return `\n${title}\n${notice}${rows}\n`;
}

export function weeklyDigestEmail(payload: WeeklyDigestPayload) {
  const base = getAppBaseUrl();
  const truncatedAny =
    payload.truncated.overdue ||
    payload.truncated.dueSoon ||
    payload.truncated.inReview ||
    payload.truncated.claimedOpen;
  const empty =
    !truncatedAny &&
    payload.overdue.length === 0 &&
    payload.dueSoon.length === 0 &&
    payload.inReview.length === 0 &&
    payload.claimedOpen.length === 0;

  const bodyHtml = empty
    ? `<p style="margin:0;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Hi @${escapeHtml(payload.username)} — nothing urgent on your plate for
        <strong>${escapeHtml(payload.weekLabel)}</strong>. Nice tide.
      </p>`
    : `<p style="margin:0 0 8px;font-size:16px;line-height:1.5;color:rgba(10,61,69,0.85);">
        Hi @${escapeHtml(payload.username)} — your Rowgon week
        (<strong>${escapeHtml(payload.weekLabel)}</strong>):
      </p>
      ${digestBarsHtml(payload)}
      ${listHtml("Overdue", payload.overdue, base, payload.truncated.overdue)}
      ${listHtml("Due in the next 7 days", payload.dueSoon, base, payload.truncated.dueSoon)}
      ${listHtml("Needs review", payload.inReview, base, payload.truncated.inReview)}
      ${listHtml("Still on your plate", payload.claimedOpen, base, payload.truncated.claimedOpen)}
      <p style="margin:20px 0 0;">
        <a href="${base}/app" style="display:inline-block;background:#0A3D45;color:#E8F7F6;text-decoration:none;padding:10px 16px;border-radius:999px;font-size:14px;font-weight:600;">
          Open Rowgon
        </a>
      </p>`;

  const bodyText = empty
    ? `Hi @${payload.username} — nothing urgent for ${payload.weekLabel}.\n${base}/app\n`
    : `Hi @${payload.username} — Rowgon week (${payload.weekLabel})\n` +
      listText("Overdue", payload.overdue, base, payload.truncated.overdue) +
      listText("Due in the next 7 days", payload.dueSoon, base, payload.truncated.dueSoon) +
      listText("Needs review", payload.inReview, base, payload.truncated.inReview) +
      listText("Still on your plate", payload.claimedOpen, base, payload.truncated.claimedOpen) +
      `\nOpen: ${base}/app\n`;

  const footer = contactFooter(emailPreferencesUrl());
  return {
    subject: empty
      ? `Rowgon weekly · clear seas`
      : `Rowgon weekly · ${payload.overdue.length ? `${payload.overdue.length} overdue` : "your week"}`,
    html: `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#E8F7F6;font-family:Georgia,'Times New Roman',serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#E8F7F6;padding:32px 16px;">
<tr><td align="center">
<table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px;border:1px solid rgba(10,61,69,0.12);">
<tr><td style="color:#0A3D45;">
<p style="margin:0 0 8px;font-size:22px;font-weight:700;">Rowgon</p>
<h1 style="margin:0 0 16px;font-size:24px;line-height:1.3;">Weekly digest</h1>
${bodyHtml}
${footer.html}
</td></tr></table>
</td></tr></table>
</body></html>`,
    text: `Rowgon\n\nWeekly digest\n\n${bodyText}${footer.text}`,
  };
}

export function digestIsEmpty(payload: WeeklyDigestPayload) {
  return (
    payload.overdue.length === 0 &&
    payload.dueSoon.length === 0 &&
    payload.inReview.length === 0 &&
    payload.claimedOpen.length === 0
  );
}
