import Link from "next/link";
import { Reveal } from "./reveal";

export default function Home() {
  return (
    <main className="backdrop flex flex-1 flex-col items-center justify-center px-6 py-16">
      <Reveal className="card flex w-full max-w-md flex-col gap-5 p-8">
      <h1 className="text-4xl font-semibold tracking-tight">Approval Desk</h1>
      <p className="text-lg text-muted">
        Invoice approvals with AI agents and durable workflows.
      </p>
      <Link
        href="/sign-in"
        className="btn-primary self-start"
      >
        Sign in
      </Link>
      </Reveal>
    </main>
  );
}
