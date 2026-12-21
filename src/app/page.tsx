import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-full max-w-2xl flex-1 flex-col justify-center gap-4 px-6 py-24">
      <h1 className="text-4xl font-semibold tracking-tight">Approval Desk</h1>
      <p className="text-lg text-zinc-600 dark:text-zinc-400">
        Invoice approvals with AI agents and durable workflows.
      </p>
      <Link
        href="/sign-in"
        className="w-fit rounded-md bg-black px-4 py-2 font-medium text-white dark:bg-white dark:text-black"
      >
        Sign in
      </Link>
    </main>
  );
}
