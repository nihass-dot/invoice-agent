import { STATE_LABELS, type InvoiceState } from "@/features/dashboard/service";
import { StatusIndicator } from "@/vendor/watermelon/StatusIndicator";

const DOTS = {
  read: "active",
  needs_review: "attention",
  failed: "attention",
  reading: "idle",
  unread: "idle",
  queued: "idle",
  processing: "idle",
  awaiting_approval: "waiting",
  overdue: "attention",
  approved: "active",
  approved_auto: "active",
  rejected: "idle",
  needs_attention: "attention",
} as const;

/** Where an invoice stands, in the same words on every page. */
export function StateBadge({ state }: { state: InvoiceState }) {
  return (
    <span className="badge inline-flex items-center gap-1.5 whitespace-nowrap">
      <StatusIndicator state={DOTS[state]} pulse={false} />
      {STATE_LABELS[state]}
    </span>
  );
}
