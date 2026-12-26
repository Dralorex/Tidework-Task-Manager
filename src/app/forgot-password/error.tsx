"use client";

export default function ForgotPasswordError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="tide-wave-bg flex min-h-screen items-center justify-center px-4 py-12">
      <div className="tide-panel w-full max-w-md p-8">
        <h1 className="font-[family-name:var(--font-display)] text-3xl text-[#0A3D45]">
          Reset password
        </h1>
        <p className="mt-3 text-sm text-[#0A3D45]/75">
          Couldn’t start a password reset. Try again in a moment.
        </p>
        <button
          type="button"
          className="tide-btn-primary mt-6"
          onClick={() => reset()}
        >
          Try again
        </button>
      </div>
    </main>
  );
}
