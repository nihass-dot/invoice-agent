import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { nextPathFromCallback } from "@/features/auth/next-path";
import { linkTokenSchema } from "@/features/auth/schema";
import { Reveal } from "../../reveal";
import { ConfirmForm } from "./confirm-form";

// The address holds a one-time secret: keep it out of the Referer header and out of search indexes.
export const metadata: Metadata = {
  title: "Finish signing in",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * Where the link in the sign-in email leads. Opening it signs nobody in: mail scanners open links too, and would use up
 * the one-time link before the person does. Only the button does.
 */
export default function ConfirmPage({ searchParams }: PageProps<"/auth/confirm">) {
  return (
    <main className="backdrop flex flex-1 flex-col items-center justify-center px-6 py-16">
      <Reveal className="card copies flex w-full max-w-md flex-col gap-5 p-8">
        <h1 className="text-3xl font-semibold tracking-tight">Finish signing in</h1>
        <Suspense fallback={<p className="text-muted">Loading...</p>}>
          <ConfirmContent searchParams={searchParams} />
        </Suspense>
      </Reveal>
    </main>
  );
}

async function ConfirmContent({ searchParams }: { searchParams: PageProps<"/auth/confirm">["searchParams"] }) {
  const params = await searchParams;
  const next = nextPathFromCallback(params.redirect_to);
  const tokenHash = linkTokenSchema.safeParse(params.token_hash);

  if (!tokenHash.success) {
    return (
      <p className="text-muted">
        This link is not complete.{" "}
        <Link href={`/sign-in?next=${encodeURIComponent(next)}`} className="text-link">
          Ask for a new email
        </Link>
        .
      </p>
    );
  }
  return <ConfirmForm tokenHash={tokenHash.data} next={next} />;
}
