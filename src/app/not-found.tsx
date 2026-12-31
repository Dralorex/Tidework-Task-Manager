import Link from "next/link";
import { BrandLockup } from "@/app/components/brand-mark";

export const metadata = {
  title: "Page not found",
  description: "That Rowgon page does not exist.",
};

export default function NotFound() {
  return (
    <main className="tide-wave-bg flex min-h-screen items-center justify-center px-4 py-12">
      <div className="tide-panel w-full max-w-md p-8 text-center">
        <Link href="/" className="inline-flex text-[#0A3D45]" aria-label="Rowgon home">
          <BrandLockup size="lg" />
        </Link>
        <h1 className="mt-6 font-[family-name:var(--font-display)] text-3xl text-[#0A3D45]">
          Page not found
        </h1>
        <p className="mt-2 text-sm text-[#0A3D45]/70">
          That link does not match a Rowgon page. Head home or sign in to open
          your workspaces.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/" className="tide-btn-primary text-sm">
            Back home
          </Link>
          <Link href="/login" className="tide-btn-secondary text-sm">
            Sign in
          </Link>
        </div>
      </div>
    </main>
  );
}
