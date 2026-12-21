import Link from "next/link";
import { BrandLockup } from "@/app/components/brand-mark";

export function PublicNav() {
  return (
    <nav className="flex flex-wrap items-center justify-between gap-3">
      <Link href="/" aria-label="Rowgon home">
        <BrandLockup size="lg" />
      </Link>
      <div className="flex items-center gap-3">
        <Link
          href="/pricing"
          className="text-sm font-semibold text-[#0A3D45]/80 hover:text-[#0A3D45]"
        >
          Pricing
        </Link>
        <Link
          href="/login"
          className="text-sm font-semibold text-[#0A3D45]/80 hover:text-[#0A3D45]"
        >
          Sign in
        </Link>
        <Link href="/signup" className="tide-btn-primary text-sm">
          Get started
        </Link>
      </div>
    </nav>
  );
}
