"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** A header link that marks the section you are in. */
export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = pathname === href || pathname.startsWith(`${href}/`);

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className="inline-flex min-h-8 items-center rounded-lg px-3 text-sm text-muted hover:bg-soft aria-[current=page]:bg-soft aria-[current=page]:font-medium aria-[current=page]:text-link"
    >
      {children}
    </Link>
  );
}
