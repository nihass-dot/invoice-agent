"use client";

import { useEffect, useRef, type ComponentProps } from "react";

// A form that succeeds can lead to another page (create an organization, accept an invitation). The pressed button is gone
// then, and nothing says where you are. Next.js announces the new title only, so the new page's heading takes the focus.
let expected = false;
let listening = false;

function forget(event: Event) {
  if (event.type === "popstate" || (event.target instanceof Element && event.target.closest("a"))) expected = false;
}

/** A form was sent: if its answer opens another page, that page's heading takes the focus. */
export function expectNewPage() {
  expected = true;
  if (listening) return;
  listening = true;
  // Going back or following a link is not an answer to the form, and must not repeat an old result.
  window.addEventListener("popstate", forget);
  document.addEventListener("click", forget, true);
}

/** True when nobody would notice that focus moves: it is nowhere, or on something that is no longer on screen. */
export function focusIsLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || active.getClientRects().length === 0;
}

/** A page's main heading. It takes the focus after a form led here, never on a normal visit or a followed link. */
export function ArrivalHeading(props: ComponentProps<"h1">) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (expected && focusIsLost()) heading.current?.focus();
    expected = false;
  }, []);
  return <h1 ref={heading} tabIndex={-1} {...props} />;
}

/** The result of the form that led here (left, deleted). It takes the focus then, so that it is read out; not on a reload. */
export function Notice(props: ComponentProps<"div">) {
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (expected) notice.current?.focus();
    expected = false;
  }, []);
  return <div ref={notice} role="status" tabIndex={-1} {...props} />;
}
