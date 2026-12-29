import type { Metadata } from "next";
import Link from "next/link";
import { PageTitle } from "./page-title";
import { Reveal } from "./reveal";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="backdrop flex flex-1 flex-col items-center justify-center px-6 py-16">
      <PageTitle title="Page not found, Approval Desk" />
      <Reveal className="card copies flex w-full max-w-md flex-col gap-5 p-8">
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-muted">
        This page does not exist, or you do not have access to it.
      </p>
      <Link href="/" className="text-link">
        Go home
      </Link>
      </Reveal>
    </main>
  );
}
