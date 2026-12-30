"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { getActor } from "@/features/organizations/queries";
import { orgSlugSchema } from "@/features/organizations/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { DECISION_MESSAGES, SETTINGS_MESSAGES } from "./messages";
import { createApprovalRepo } from "./repo";
import { decide, saveSettings } from "./service";
import type { DecisionActionState, SettingsActionState } from "./types";

/** The signed-in person's verified membership for the organization in the form; null when they have none. */
async function membershipFor(formData: FormData) {
  // `redirect` works by throwing, so callers keep this outside their try blocks.
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  const slug = orgSlugSchema.safeParse(formData.get("orgSlug"));
  try {
    return slug.success ? ((await getActor(slug.data))?.membership ?? null) : null;
  } catch {
    return "unavailable" as const;
  }
}

/** A failed cache refresh must not hide the real answer. */
function refresh(path: string) {
  try {
    revalidatePath(path);
  } catch {}
}

/**
 * Approves or rejects one invoice (fields: `orgSlug`, `taskId`, `extractionId`, `decision`, `reason`). The database
 * records it as the signed-in person and decides again whether they may. Never throws to the client.
 */
export async function decideAction(_previous: DecisionActionState, formData: FormData): Promise<DecisionActionState> {
  const membership = await membershipFor(formData);
  if (membership === "unavailable") return { status: "error", message: DECISION_MESSAGES.unavailable };
  if (!membership) return { status: "error", message: DECISION_MESSAGES.forbidden };

  const supabase = await createSupabaseServerClient();
  const result = await decide(
    {
      orgId: membership.org.id,
      taskId: formData.get("taskId"),
      extractionId: formData.get("extractionId"),
      decision: formData.get("decision"),
      reason: formData.get("reason"),
    },
    membership.role,
    { repo: createApprovalRepo(supabase) },
  );
  if (!result.ok && (result.reason === "reason_required" || result.reason === "reason_too_long")) {
    return { status: "error", message: DECISION_MESSAGES[result.reason], field: "reason" };
  }
  // Also after a refusal: it usually means that the page is out of date.
  refresh(`/${membership.org.slug}/approvals`);
  refresh(`/${membership.org.slug}/approvals/${String(formData.get("taskId"))}`);
  return result.ok ? { status: "done", decision: result.decision } : { status: "error", message: DECISION_MESSAGES[result.reason] };
}

/** Saves the organization's approval settings. Owners and admins only; the database checks again. */
export async function saveSettingsAction(_previous: SettingsActionState, formData: FormData): Promise<SettingsActionState> {
  const failed = (reason: keyof typeof SETTINGS_MESSAGES, fields = {}): SettingsActionState => ({ status: "error", message: SETTINGS_MESSAGES[reason], fields });
  const membership = await membershipFor(formData);
  if (membership === "unavailable") return failed("unavailable");
  if (!membership) return failed("forbidden");

  const text = (name: string) => String(formData.get(name) ?? "");
  const form = {
    enabled: formData.get("enabled") === "on",
    maxAmount: text("maxAmount"),
    currency: text("currency"),
    minConfidence: text("minConfidence"),
    slaHours: text("slaHours"),
  };
  const supabase = await createSupabaseServerClient();
  const result = await saveSettings({ orgId: membership.org.id, form }, membership.role, { repo: createApprovalRepo(supabase) });
  if (!result.ok) return failed(result.reason, result.reason === "invalid" ? result.fields : {});
  refresh(`/${membership.org.slug}/settings/approvals`);
  return { status: "done" };
}
