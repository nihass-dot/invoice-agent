"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { rateLimitMessage } from "@/features/limits/messages";
import { checkLimits } from "@/features/limits/service";
import { getLimitStore, reportUnavailable } from "@/features/limits/store";
import { getActor } from "@/features/organizations/queries";
import { orgSlugSchema } from "@/features/organizations/schema";
import { logEvent } from "@/lib/log";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { CORRECTION_MESSAGES, DECISION_MESSAGES, READING_REQUEST_MESSAGES, REOPEN_MESSAGES, SETTINGS_MESSAGES } from "./messages";
import { createApprovalRepo } from "./repo";
import { CORRECTION_FIELDS } from "./schema";
import { correct, decide, reopen, requestReading, saveSettings } from "./service";
import type { CorrectionActionState, DecisionActionState, ReadingRequestState, ReopenState, SettingsActionState } from "./types";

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

/**
 * Corrects the values of one waiting invoice (fields: `orgSlug`, `taskId`, `extractionId` and the seven values as typed).
 * The database records it as the signed-in person and decides again whether they may. Never throws to the client.
 */
export async function correctAction(_previous: CorrectionActionState, formData: FormData): Promise<CorrectionActionState> {
  const failed = (reason: keyof typeof CORRECTION_MESSAGES, fields = {}): CorrectionActionState => ({ status: "error", message: CORRECTION_MESSAGES[reason], fields });
  const membership = await membershipFor(formData);
  if (membership === "unavailable") return failed("unavailable");
  if (!membership) return failed("forbidden");

  const form = Object.fromEntries(CORRECTION_FIELDS.map((name) => [name, String(formData.get(name) ?? "")]));
  const supabase = await createSupabaseServerClient();
  const result = await correct(
    { orgId: membership.org.id, taskId: formData.get("taskId"), extractionId: formData.get("extractionId"), form },
    membership.role,
    { repo: createApprovalRepo(supabase) },
  );
  if (!result.ok && result.reason === "invalid") return failed("invalid", result.fields);
  // Also after a refusal: it usually means that the page is out of date.
  refresh(`/${membership.org.slug}/approvals`);
  refresh(`/${membership.org.slug}/approvals/${String(formData.get("taskId"))}`);
  return result.ok ? { status: "done", extractionId: result.extractionId } : failed(result.reason);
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
    dailyMaxAmount: text("dailyMaxAmount"),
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

/**
 * Asks the workflow for another reading of a waiting invoice (fields: `orgSlug`, `invoiceId`). Any member may. It counts
 * towards the same limits per minute as starting a reading (spec 008). The database refuses a repeated request itself.
 */
export async function requestReadingAction(_previous: ReadingRequestState, formData: FormData): Promise<ReadingRequestState> {
  const failed = (message: string): ReadingRequestState => ({ status: "error", message });
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  const membership = await membershipFor(formData);
  if (membership === "unavailable") return failed(READING_REQUEST_MESSAGES.unavailable);
  if (!membership) return failed(READING_REQUEST_MESSAGES.forbidden);

  const who = { userId: user.id, orgId: membership.org.id };
  const limited = await checkLimits("extraction", who, { store: getLimitStore(), onUnavailable: reportUnavailable });
  if (!limited.ok) {
    logEvent("rate_limited", { action: "extraction", scope: limited.scope, org: who.orgId });
    return failed(rateLimitMessage("extraction", limited));
  }

  const supabase = await createSupabaseServerClient();
  const result = await requestReading({ invoiceId: formData.get("invoiceId") }, { repo: createApprovalRepo(supabase) });
  // Also after a refusal: it usually means that the page is out of date.
  refresh(`/${membership.org.slug}/invoices/${String(formData.get("invoiceId"))}`);
  if (!result.ok) return failed(READING_REQUEST_MESSAGES[result.reason]);
  return { status: "asked", message: READING_REQUEST_MESSAGES[result.asked ? "asked" : "already_asked"] };
}

/** Opens a finished invoice again (fields: `orgSlug`, `invoiceId`, `reason`). Never throws to the client. */
export async function reopenAction(_previous: ReopenState, formData: FormData): Promise<ReopenState> {
  const failed = (reason: keyof typeof REOPEN_MESSAGES): ReopenState => ({ status: "error", message: REOPEN_MESSAGES[reason] });
  const membership = await membershipFor(formData);
  if (membership === "unavailable") return failed("unavailable");
  if (!membership) return failed("forbidden");

  const supabase = await createSupabaseServerClient();
  const result = await reopen({ invoiceId: formData.get("invoiceId"), reason: formData.get("reason") }, membership.role, { repo: createApprovalRepo(supabase) });
  // Also after a refusal: it usually means that the page is out of date.
  refresh(`/${membership.org.slug}/invoices/${String(formData.get("invoiceId"))}`);
  return result.ok ? { status: "done" } : failed(result.reason);
}
