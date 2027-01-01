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
import { MAX_INVOICE_BYTES } from "./file";
import { DELETE_MESSAGES, duplicateMessage, UPLOAD_MESSAGES } from "./messages";
import { getInvoiceById } from "./queries";
import { createInvoiceDeleteRepo, createInvoiceRepo } from "./repo";
import { deleteInvoice, uploadInvoice } from "./service";
import type { DeleteActionState, UploadActionState } from "./types";

const isUploadState = (value: unknown): value is UploadActionState =>
  typeof value === "object" && value !== null && ["error", "duplicate", "done"].includes((value as { status?: unknown }).status as string);

/**
 * Uploads one invoice file (form fields: `orgSlug`, `file`, `idempotencyKey`). Never throws to the client.
 * The organization comes from the slug and the caller's verified membership, never from a client-sent id.
 * Spec 008: a repeated submission (same key) gets the first answer; requests over the per-person or per-organization
 * limit are refused before anything is stored.
 */
export async function uploadInvoiceAction(
  _previous: UploadActionState,
  formData: FormData,
): Promise<UploadActionState> {
  // `redirect` works by throwing, so it stays outside every try block.
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");

  const orgSlug = orgSlugSchema.safeParse(formData.get("orgSlug"));
  let actor;
  try {
    actor = orgSlug.success ? await getActor(orgSlug.data) : null;
  } catch {
    return { status: "error", message: UPLOAD_MESSAGES.unavailable };
  }
  if (!actor) return { status: "error", message: UPLOAD_MESSAGES.forbidden };

  const who = { userId: user.id, orgId: actor.membership.org.id };
  const deps = { store: getLimitStore(), onUnavailable: reportUnavailable };
  const answer = await withIdempotency("upload", who, formData.get("idempotencyKey"), () => uploadOnce(actor, who, formData, deps), {
    ...deps,
    isResult: isUploadState,
  });
  return answer.kind === "in_progress" ? { status: "error", message: IN_PROGRESS_MESSAGE.upload } : answer.result;
}

type Actor = NonNullable<Awaited<ReturnType<typeof getActor>>>;

/** One upload attempt, after the caller is known: the request limits, then the upload itself. Never throws. */
async function uploadOnce(
  actor: Actor,
  who: { userId: string; orgId: string },
  formData: FormData,
  deps: Parameters<typeof checkLimits>[2],
): Promise<UploadActionState> {
  const limited = await checkLimits("upload", who, deps);
  if (!limited.ok) {
    logEvent("rate_limited", { action: "upload", scope: limited.scope, org: who.orgId });
    return { status: "error", message: rateLimitMessage("upload", limited) };
  }

  const file = formData.get("file");
  if (!(file instanceof File)) return { status: "error", message: UPLOAD_MESSAGES.invalid_input };
  // Refuse before reading a large file into memory. (A body over the 4.5 MB request limit never reaches this
  // action: Next.js answers 413 first, so the form must also check the size in the browser.)
  if (file.size > MAX_INVOICE_BYTES) return { status: "error", message: UPLOAD_MESSAGES.too_large };

  let result;
  try {
    const supabase = await createSupabaseServerClient();
    result = await uploadInvoice(
      { orgId: actor.membership.org.id, file: { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name } },
      { repo: createInvoiceRepo(supabase) },
    );
  } catch {
    return { status: "error", message: UPLOAD_MESSAGES.unavailable };
  }

  if (result.ok) {
    try {
      revalidatePath(`/${actor.membership.org.slug}/invoices`);
    } catch {
      // The invoice exists. A failed cache refresh must not make the person think it did not.
    }
    return { status: "done", invoiceId: result.invoiceId };
  }
  const message = UPLOAD_MESSAGES[result.reason];
  if (result.reason === "duplicate") {
    // Say when and by whom the first copy was uploaded. If that lookup fails, the plain message still works.
    const first = result.invoiceId ? await getInvoiceById(result.invoiceId).catch(() => null) : null;
    return { status: "duplicate", message: duplicateMessage(first), invoiceId: result.invoiceId ?? null };
  }
  if (result.reason === "duplicate_in_progress") return { status: "duplicate", message, invoiceId: null };
  return { status: "error", message };
}

/**
 * Deletes an invoice and its file (form fields: `orgSlug`, `invoiceId`). Owner or admin only: the role comes from
 * the caller's verified membership, never from the form, and the database checks it again. Goes back to the list on
 * success. Never throws to the client.
 */
export async function deleteInvoiceAction(
  _previous: DeleteActionState,
  formData: FormData,
): Promise<DeleteActionState> {
  // `redirect` works by throwing, so it stays outside every try block.
  if (!(await getCurrentUser())) redirect("/sign-in");

  const orgSlug = orgSlugSchema.safeParse(formData.get("orgSlug"));
  let actor;
  try {
    actor = orgSlug.success ? await getActor(orgSlug.data) : null;
  } catch {
    return { status: "error", message: DELETE_MESSAGES.unavailable };
  }
  if (!actor) return { status: "error", message: DELETE_MESSAGES.forbidden };

  let result;
  try {
    const supabase = await createSupabaseServerClient();
    result = await deleteInvoice(
      { orgId: actor.membership.org.id, invoiceId: formData.get("invoiceId") },
      { role: actor.membership.role },
      { repo: createInvoiceDeleteRepo(supabase) },
    );
  } catch {
    return { status: "error", message: DELETE_MESSAGES.unavailable };
  }
  const listPath = `/${actor.membership.org.slug}/invoices`;
  // Already gone (a second tab, or someone else deleted it first): there is nothing left to retry on this page.
  if (!result.ok && result.reason === "not_found") redirect(`${listPath}?notice=gone`);
  if (!result.ok) return { status: "error", message: DELETE_MESSAGES[result.reason] };

  try {
    revalidatePath(listPath);
  } catch {
    // The invoice is deleted; a failed cache refresh must not say otherwise.
  }
  // If the file could not be removed the invoice is still gone, but the person is told, with the reference
  // (`invoiceId`) an operator needs to remove the file. Nothing else in the app can see it any more.
  redirect(result.fileRemoved ? `${listPath}?notice=deleted` : `${listPath}?notice=file_left&ref=${result.invoiceId}`);
}
