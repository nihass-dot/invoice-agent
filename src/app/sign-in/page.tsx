import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { safeNextPath } from "@/features/auth/next-path";
import { getCurrentUser } from "@/features/auth/queries";
import { SignInForm } from "./sign-in-form";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export const metadata: Metadata = { title: "Sign in" };

// The heading is static and prerenders instantly. Reading `searchParams` is request-time data
// (Cache Components), so the form that needs it streams in behind <Suspense>.
export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <main className="mx-auto flex min-h-full max-w-md flex-1 flex-col justify-center gap-6 px-6 py-24">
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          Enter your email and we will send you a link. No password needed.
        </p>
      </div>
      <Suspense fallback={<FormSkeleton />}>
        <SignInFormLoader searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function SignInFormLoader({
  searchParams,
}: {
  searchParams: PageProps<"/sign-in">["searchParams"];
}) {
  const params = await searchParams;
  const next = safeNextPath(first(params.next));
  const linkProblem = first(params.error) === "link_invalid";

  // Already signed in? Skip the form. This asks the auth server (getUser), so a revoked session
  // is treated as signed out and shows the form instead of looping (see src/proxy.ts).
  const user = await getCurrentUser();
  if (user) redirect(next);

  return <SignInForm next={next} linkProblem={linkProblem} />;
}

function FormSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden="true">
      <div className="h-16 animate-pulse rounded-md bg-zinc-100 dark:bg-zinc-900" />
      <div className="h-10 animate-pulse rounded-md bg-zinc-100 dark:bg-zinc-900" />
    </div>
  );
}
