"use client";

import { useEffect, useRef, type ComponentProps } from "react";

/** A <details> menu that also closes on Escape (focus returns to its button), outside clicks and link clicks. */
export function DismissibleDetails(props: ComponentProps<"details">) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const details = ref.current;
      if (event.key !== "Escape" || !details?.open) return;
      details.open = false;
      details.querySelector("summary")?.focus();
    }
    function onClick(event: MouseEvent) {
      const details = ref.current;
      if (!details?.open) return;
      const target = event.target as Element;
      // The layout stays mounted between pages, so a followed link must close the menu itself.
      if (!details.contains(target) || target.closest("a")) details.open = false;
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("click", onClick);
    };
  }, []);

  return <details ref={ref} {...props} />;
}
