import Link from "next/link";
import { getMyOrganizations } from "@/features/organizations/queries";

/**
 * Lists the signed-in user's own organizations (and nobody else's) so they can move between them.
 * A plain <details> menu: it works without client JavaScript.
 */
export async function OrgSwitcher({ currentSlug }: { currentSlug: string }) {
  const organizations = await getMyOrganizations();

  return (
    <details className="relative" data-testid="org-switcher">
      <summary className="cursor-pointer text-sm text-zinc-600 dark:text-zinc-400">
        Switch organization
      </summary>
      <ul className="absolute left-0 z-10 mt-2 flex min-w-56 flex-col gap-1 rounded-md border border-zinc-300 bg-white p-2 shadow-sm dark:border-zinc-700 dark:bg-zinc-900">
        {organizations.map(({ org, role }) => (
          <li key={org.id}>
            <Link
              href={`/${org.slug}`}
              aria-current={org.slug === currentSlug ? "page" : undefined}
              className="flex items-center justify-between gap-4 rounded px-2 py-1 text-sm hover:bg-zinc-100 aria-[current=page]:font-semibold dark:hover:bg-zinc-800"
            >
              <span>{org.name}</span>
              <span className="text-xs text-zinc-500">{role}</span>
            </Link>
          </li>
        ))}
        <li className="border-t border-zinc-200 pt-1 dark:border-zinc-800">
          <Link href="/onboarding" className="block rounded px-2 py-1 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
            Create organization
          </Link>
        </li>
      </ul>
    </details>
  );
}
