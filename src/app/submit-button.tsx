"use client";

import type { ComponentProps } from "react";
import { expectNewPage } from "./arrival";

/**
 * A form's send button. While the answer is awaited it is aria-disabled, not disabled: a disabled button drops keyboard
 * focus to the page body, and a screen reader then loses its place. A second press is ignored meanwhile.
 */
export function SubmitButton({
  pending,
  waiting,
  children,
  ...props
}: Omit<ComponentProps<"button">, "type" | "onClick"> & { pending: boolean; waiting: string }) {
  return (
    <button
      {...props}
      type="submit"
      aria-disabled={pending || undefined}
      onClick={(event) => {
        if (pending) event.preventDefault();
        else expectNewPage();
      }}
    >
      {pending ? waiting : children}
    </button>
  );
}
