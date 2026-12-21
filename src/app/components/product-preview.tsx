export function ProductPreview() {
  return (
    <figure className="tide-panel overflow-hidden p-4">
      <figcaption className="text-xs font-semibold uppercase tracking-wide text-[color:var(--tide-deep)]">
        Workspace preview
      </figcaption>
      <div className="mt-3 grid gap-3 md:grid-cols-[10rem_1fr]">
        <div className="rounded-lg bg-[color:var(--tide-deep)]/5 p-3 text-sm text-[color:var(--foreground)]">
          <p className="font-semibold">Operations</p>
          <ul className="mt-2 space-y-1 text-[color:var(--foreground)]">
            <li>General</li>
            <li className="pl-3">Opening</li>
            <li className="pl-3">Close</li>
          </ul>
        </div>
        <div className="space-y-2">
          <article className="rounded-lg border border-[color:var(--panel-border)] bg-[color:var(--panel-bg)] p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-[color:var(--tide-title)]">
                Restock the front case
              </p>
              <span className="rounded-md bg-[#E85D4C]/18 px-2 py-0.5 text-[11px] font-semibold uppercase text-[#9b2f22]">
                Critical
              </span>
            </div>
            <p className="mt-1 text-sm text-[color:var(--foreground)]">
              Claimed · ready for review
            </p>
          </article>
          <article className="rounded-lg border border-[color:var(--panel-border)] bg-[color:var(--panel-bg)] p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-[color:var(--tide-title)]">
                Count the till
              </p>
              <span className="rounded-md bg-[#F0A202]/20 px-2 py-0.5 text-[11px] font-semibold uppercase text-[color:var(--foreground)]">
                High
              </span>
            </div>
            <p className="mt-1 text-sm text-[color:var(--foreground)]">
              Open · claim to start
            </p>
          </article>
        </div>
      </div>
    </figure>
  );
}
