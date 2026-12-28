"use client";

import SpotlightCard from "@/vendor/react-bits/SpotlightCard";

/** A card lit in canary under the pointer or keyboard focus, in the page's own colours. */
export function GlowCard({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return (
    <SpotlightCard
      className={`h-full rounded-xl! p-6! ${className}`}
      spotlightColor="var(--canary)"
      intensity={0.2}
      borderGlow={0.9}
      style={
        {
          "--spotlight-card-surface": "var(--surface)",
          "--spotlight-card-border": "var(--line)",
          "--spotlight-card-shadow": "none",
        } as React.CSSProperties
      }
    >
      {children}
    </SpotlightCard>
  );
}
