"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { getActor } from "@/features/organizations/queries";
import { orgSlugSchema } from "@/features/organizations/schema";
import { IN_PROGRESS_MESSAGE, rateLimitMessage } from "@/features/limits/messages";
import { checkLimits, withIdempotency } from "@/features/limits/service";
import { getLimitStore, reportUnavailable } from "@/features/limits/store";
import { logEvent } from "@/lib/log";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createAgentClientFromEnv } from "./agent-client";
import { EXTRACTION_MESSAGES } from "./messages";
import { createExtractionRepo } from "./repo";
import { invoiceIdSchema } from "./schema";
import { runExtraction } from "./service";
import type { ExtractActionState } from "./types";

/**
 * Reads one invoice with the agent (form fields: `orgSlug`, `invoiceId`). Any member of the organization may; the
 * database decides again. Never throws to the client. For spec 003 the whole run is this one request (rule 12); spec
 * 004 moves `runExtraction` into a workflow step and only this caller changes.
 * Spec 008: a repeated submission (same `idempotencyKey`) gets the first answer and starts no second run; requests over
 * the per-person or per-organization limit are refused before a run row exists.
 */
export async function runExtractionAction(
  _previous: ExtractActionState,
  formData: FormData,
): Promise<ExtractActionState> {
  // `redirect` works by throwing, so it stays outside every try block.
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");

  const orgSlug = orgSlugSchema.safeParse(formData.get("orgSlug"));
  let actor;
  try {
    actor = orgSlug.success ? await getActor(orgSlug.data) : null;
  } catch {
    return { status: "error", message: EXTRACTION_MESSAGES.internal_error };
  }
  if (!actor) return { status: "error", message: EXTRACTION_MESSAGES.forbidden };

  const who = { userId: user.id, orgId: actor.membership.org.id };
  const deps = { store: getLimitStore(), onUnavailable: reportUnavailable };
  const signedIn = actor;
  const answer = await withIdempotency("extraction", who, formData.get("idempotencyKey"), () => extractOnce(signedIn, who, formData, deps), {
    ...deps,
    isResult: isExtractState,
  });
  return answer.kind === "in_progress" ? { status: "error", message: IN_PROGRESS_MESSAGE.extraction } : answer.result;
}

const isExtractState = (value: unknown): value is ExtractActionState =>
  typeof value === "object" && value !== null && ["error", "done"].includes((value as { status?: unknown }).status as string);

type Actor = NonNullable<Awaited<ReturnType<typeof getActor>>>;

/** One reading attempt, after the caller is known: the request limits, then the run itself. Never throws. */
async function extractOnce(
  actor: Actor,
  who: { userId: string; orgId: string },
  formData: FormData,
  deps: Parameters<typeof checkLimits>[2],
): Promise<ExtractActionState> {
  const limited = await checkLimits("extraction", who, deps);
  if (!limited.ok) {
    logEvent("rate_limited", { action: "extraction", scope: limited.scope, org: who.orgId });
    return { status: "error", message: rateLimitMessage("extraction", limited) };
  }

  let result;
  try {
    const supabase = await createSupabaseServerClient();
    result = await runExtraction(
      { orgId: actor.membership.org.id, invoiceId: formData.get("invoiceId") },
      { repo: createExtractionRepo(supabase), agent: createAgentClientFromEnv() },
    );
  } catch {
    return { status: "error", message: EXTRACTION_MESSAGES.internal_error };
  }

  // A run row now exists (or the refusal is final): show it in the history either way.
  try {
    const invoiceId = invoiceIdSchema.safeParse(formData.get("invoiceId"));
    if (invoiceId.success) revalidatePath(`/${actor.membership.org.slug}/invoices/${invoiceId.data}`);
  } catch {
    // The run is recorded. A failed cache refresh must not say otherwise.
  }
  if (!result.ok) return { status: "error", message: EXTRACTION_MESSAGES[result.reason] };
  return { status: "done", outcome: result.outcome, runId: result.runId };
}
