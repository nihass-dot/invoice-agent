import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { signOutAction } from "@/features/auth/actions";
import { getCurrentUser } from "@/features/auth/queries";
import { acceptInvitationSchema } from "@/features/invitations/schema";
import { AcceptForm } from "./accept-form";

// The URL holds a secret. Do not send it to other sites in the Referer header, and keep the page
// out of search indexes.
export const metadata: Metadata = {
  title: "Invitation",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

// The heading is static. Reading `params` and the session is request-time data (Cache Components),
// so everything that depends on them streams in behind <Suspense>.
export default function InvitePage({ params }: PageProps<"/invite/[token]">) {
  return (
    <main className="mx-auto flex min-h-full max-w-md flex-1 flex-col justify-center gap-6 px-6 py-24">
      <h1 className="text-3xl font-semibold tracking-tight">Join an organization</h1>
      <Suspense fallback={<p className="text-zinc-500 dark:text-zinc-400">Loading...</p>}>
        <InviteContent params={params} />
      </Suspense>
    </main>
  );
}

async function InviteContent({ params }: { params: PageProps<"/invite/[token]">["params"] }) {
  const { token } = await params;

  // Cheap format check first: junk in the URL never reaches the database.
  if (!acceptInvitationSchema.safeParse({ token }).success) {
    return (
      <p role="alert" className="text-zinc-700 dark:text-zinc-300">
        This invitation link is not valid. Ask the person who invited you for a new one.
      </p>
    );
  }

  // Asks the auth server; never trusts cookie contents alone.
  const user = await getCurrentUser();

  if (!user) {
    const next = encodeURIComponent(`/invite/${token}`);
    return (
      <div className="flex flex-col gap-4">
        <p className="text-zinc-700 dark:text-zinc-300">
          You have been invited to join an organization. Sign in with the email address the
          invitation was sent to, then come back here to accept it.
        </p>
        <Link
          href={`/sign-in?next=${next}`}
          className="rounded-md bg-black px-4 py-2 text-center font-medium text-white dark:bg-white dark:text-black"
        >
          Sign in to continue
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-zinc-700 dark:text-zinc-300">
        Signed in as <strong data-testid="signed-in-email">{user.email}</strong>. You will join the
        organization with the role you were invited to.
      </p>
      <AcceptForm token={token} />
      <form action={signOutAction}>
        <button type="submit" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          Use a different account
        </button>
      </form>
    </div>
  );
}
