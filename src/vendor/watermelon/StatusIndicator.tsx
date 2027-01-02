const COLORS = {
  active: "bg-approve",
  waiting: "bg-canary",
  attention: "bg-carbon",
  idle: "bg-muted",
} as const;

/** A coloured dot. Decoration: the words beside it carry the meaning. */
export function StatusIndicator({ state = "idle" }: { state?: keyof typeof COLORS }) {
  return <span className={`inline-flex size-2 shrink-0 rounded-full ${COLORS[state]}`} aria-hidden="true" />;
}
