import Link from "next/link";

/** What someone with the role `member` sees on the approval pages (spec 004 rule 22). */
export function DecidersOnly({ orgSlug }: { orgSlug: string }) {
  return (
    <p className="card" data-testid="deciders-only">
      Only approvers, admins and owners can approve or reject invoices. You can follow your organization&apos;s invoices in the{" "}
      <Link href={`/${orgSlug}/invoices`} className="text-link">
        invoice list
      </Link>
      .
    </p>
  );
}
