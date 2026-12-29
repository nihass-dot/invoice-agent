"use client";

import { useEffect } from "react";

/**
 * Sets the tab title from inside the page. Only for the not-found page: when a page turns out not to exist after
 * streaming has started, its own title has already been sent and Next.js does not replace it.
 */
export function PageTitle({ title }: { title: string }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return null;
}
