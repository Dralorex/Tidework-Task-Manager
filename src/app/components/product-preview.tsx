export function ProductPreview() {
  return (
    <figure className="tide-panel overflow-hidden p-4">
      <figcaption className="text-xs font-semibold uppercase tracking-wide text-[#0A3D45]/50">
        Workspace preview
      </figcaption>
      <div className="mt-3 grid gap-3 md:grid-cols-[10rem_1fr]">
        <div className="rounded-lg bg-[#0A3D45]/5 p-3 text-sm text-[#0A3D45]">
          <p className="font-semibold">Operations</p>
          <ul className="mt-2 space-y-1 text-[#0A3D45]/75">
            <li>General</li>
            <li className="pl-3">Opening</li>
            <li className="pl-3">Close</li>
          </ul>
        </div>
        <div className="space-y-2">
          <article className="rounded-lg border border-[#0A3D45]/10 bg-white/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-[#0A3D45]">Restock the front case</p>
              <span className="rounded-md bg-[#E85D4C]/18 px-2 py-0.5 text-[11px] font-semibold uppercase text-[#9b2f22]">
                Critical
              </span>
            </div>
            <p className="mt-1 text-sm text-[#0A3D45]/65">
              Claimed · ready for review
            </p>
          </article>
          <article className="rounded-lg border border-[#0A3D45]/10 bg-white/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-[#0A3D45]">Count the till</p>
              <span className="rounded-md bg-[#F0A202]/20 px-2 py-0.5 text-[11px] font-semibold uppercase text-[#0A3D45]">
                High
              </span>
            </div>
            <p className="mt-1 text-sm text-[#0A3D45]/65">Open · claim to start</p>
          </article>
        </div>
      </div>
    </figure>
  );
}
