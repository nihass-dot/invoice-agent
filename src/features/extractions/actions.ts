"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { getActor } from "@/features/organizations/queries";
import { orgSlugSchema } from "@/features/organizations/schema";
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
 */
export async function runExtractionAction(
  _previous: ExtractActionState,
  formData: FormData,
): Promise<ExtractActionState> {
  // `redirect` works by throwing, so it stays outside every try block.
  if (!(await getCurrentUser())) redirect("/sign-in");

  const orgSlug = orgSlugSchema.safeParse(formData.get("orgSlug"));
  let actor;
  try {
    actor = orgSlug.success ? await getActor(orgSlug.data) : null;
  } catch {
    return { status: "error", message: EXTRACTION_MESSAGES.internal_error };
  }
  if (!actor) return { status: "error", message: EXTRACTION_MESSAGES.forbidden };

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
