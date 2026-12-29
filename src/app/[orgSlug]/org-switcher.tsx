import Link from "next/link";
import { DismissibleDetails } from "./dismissible-details";
import { getMyOrganizations } from "@/features/organizations/queries";
import { ROLE_LABELS } from "@/features/organizations/roles";

/**
 * Lists the signed-in user's own organizations (and nobody else's) so they can move between them.
 * A <details> menu: it opens and closes without client JavaScript; with it, Escape and outside clicks close it too.
 */
export async function OrgSwitcher({ currentSlug }: { currentSlug: string }) {
  const organizations = await getMyOrganizations();

  return (
    <DismissibleDetails className="relative" data-testid="org-switcher">
      <summary className="min-h-6 cursor-pointer text-sm leading-6 text-muted">
        Switch organization
      </summary>
      <ul className="absolute left-0 z-10 mt-2 flex min-w-56 flex-col gap-1 rounded-lg border border-line bg-surface p-2 shadow-lg">
        {organizations.map(({ org, role }) => (
          <li key={org.id}>
            <Link
              href={`/${org.slug}`}
              aria-current={org.slug === currentSlug ? "page" : undefined}
              className="flex items-center justify-between gap-4 rounded px-2 py-1 text-sm hover:bg-soft aria-[current=page]:font-semibold"
            >
              <span>{org.name}</span>
              <span className="text-xs text-muted">{ROLE_LABELS[role]}</span>
            </Link>
          </li>
        ))}
        <li className="border-t border-line pt-1">
          <Link href="/onboarding" className="block rounded px-2 py-1 text-sm hover:bg-soft">
            Create organization
          </Link>
        </li>
      </ul>
    </DismissibleDetails>
  );
}
