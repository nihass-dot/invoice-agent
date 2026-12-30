import { createSupabaseServerClient } from "@/lib/supabase/server";
import { urgency } from "./format";
import { createApprovalRepo } from "./repo";
import { getSettings, getTask, getTimeline, listQueue } from "./service";

/** One page of the invoices waiting for a decision (deciders only, enforced by the database). Server Components only. */
export async function getApprovalQueue(orgId: string, page: unknown) {
  const supabase = await createSupabaseServerClient();
  const queue = await listQueue({ orgId, page }, { repo: createApprovalRepo(supabase) });
  const now = new Date();
  return { ...queue, rows: queue.rows.map((row) => ({ ...row, urgency: urgency(row, now) })) };
}

/** One task, or null when it is not this organization's. Server Components only. */
export async function getApprovalTask(orgId: string, taskId: string) {
  const supabase = await createSupabaseServerClient();
  const task = await getTask({ orgId, taskId }, { repo: createApprovalRepo(supabase) });
  return task && { ...task, urgency: urgency(task, new Date()) };
}

/** An invoice's timeline, oldest first (members only, enforced by `list_timeline`). Server Components only. */
export async function getInvoiceTimeline(invoiceId: string) {
  const supabase = await createSupabaseServerClient();
  return getTimeline({ invoiceId }, { repo: createApprovalRepo(supabase) });
}

/** How this organization's invoices are routed; any member may look. Server Components only. */
export async function getApprovalSettings(orgId: string) {
  const supabase = await createSupabaseServerClient();
  return getSettings({ orgId }, { repo: createApprovalRepo(supabase) });
}
