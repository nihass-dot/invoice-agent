"use client";

/** Shown when a page could not be loaded. The error itself may hold internal text, so it is not shown. */
export default function AppError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col items-start gap-6 px-6 py-12">
      <h1 className="text-4xl font-bold tracking-tight">Something went wrong</h1>
      <p role="alert">We couldn&apos;t load this page. Please try again shortly.</p>
      <button type="button" onClick={() => retry()} className="btn-secondary">
        Try again
      </button>
    </main>
  );
}
