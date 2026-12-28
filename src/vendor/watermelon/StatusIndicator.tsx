const COLORS = {
  active: "bg-approve",
  waiting: "bg-canary",
  attention: "bg-carbon",
  idle: "bg-muted",
} as const;

/** A coloured dot; every state but idle pulses. Decoration: the words beside it carry the meaning. */
export function StatusIndicator({ state = "idle", pulse = true }: { state?: keyof typeof COLORS; pulse?: boolean }) {
  return (
    <span className="relative inline-flex size-2 shrink-0" aria-hidden="true">
      {pulse && state !== "idle" && (
        <span className={`absolute inline-flex size-2 rounded-full opacity-75 motion-safe:animate-ping ${COLORS[state]}`} />
      )}
      <span className={`relative inline-flex size-2 rounded-full ${COLORS[state]}`} />
    </span>
  );
}
