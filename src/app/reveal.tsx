"use client";

import { animate } from "animejs";
import { useLayoutEffect, useRef } from "react";

/**
 * Fades its content in. Does nothing for people who ask for reduced motion. Only the wrapper is animated: children
 * may still be hydrating behind <Suspense>, and changing their styles then breaks hydration.
 */
export function Reveal({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = animate(element, {
      opacity: [0, 1],
      translateY: [10, 0],
      duration: 420,
      ease: "out(3)",
    });
    return () => {
      animation.revert();
    };
  }, []);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
