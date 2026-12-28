"use client";

import { MotionConfig, motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** A side panel link. The highlight marks the section you are in and slides to it when you move. */
export function NavLink({ href, exact = false, children }: { href: string; exact?: boolean; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = pathname === href || (!exact && pathname.startsWith(`${href}/`));

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className="relative isolate inline-flex min-h-9 items-center gap-2.5 rounded-lg px-3 text-sm text-muted transition-colors hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-on-accent"
    >
      {active && (
        <MotionConfig reducedMotion="user">
          <motion.span
            layoutId="nav-highlight"
            transition={{ type: "spring", duration: 0.4, bounce: 0.15 }}
            className="absolute inset-0 -z-10 rounded-lg bg-canary"
            aria-hidden="true"
          />
        </MotionConfig>
      )}
      {children}
    </Link>
  );
}
