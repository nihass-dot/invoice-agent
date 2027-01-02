import { URGENCY_LABELS, type Urgency } from "@/features/approvals/format";
import { StatusIndicator } from "@/vendor/watermelon/StatusIndicator";

const DOTS = { overdue: "attention", due_soon: "waiting", waiting: "idle" } as const;

/** Where a task stands on its clock (spec 004 rule 13). */
export function UrgencyBadge({ urgency }: { urgency: Urgency }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm whitespace-nowrap" data-testid="task-urgency">
      <StatusIndicator state={DOTS[urgency]} />
      {URGENCY_LABELS[urgency]}
    </span>
  );
}
