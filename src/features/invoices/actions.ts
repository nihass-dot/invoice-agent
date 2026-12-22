"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/features/auth/queries";
import { getActor } from "@/features/organizations/queries";
import { orgSlugSchema } from "@/features/organizations/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { MAX_INVOICE_BYTES } from "./file";
import { duplicateMessage, UPLOAD_MESSAGES } from "./messages";
import { getInvoiceById } from "./queries";
import { createInvoiceRepo } from "./repo";
import { uploadInvoice } from "./service";
import type { UploadActionState } from "./types";

/**
 * Uploads one invoice file (form fields: `orgSlug`, `file`). Never throws to the client.
 * The organization comes from the slug and the caller's verified membership, never from a client-sent id.
 */
export async function uploadInvoiceAction(
  _previous: UploadActionState,
  formData: FormData,
): Promise<UploadActionState> {
  // `redirect` works by throwing, so it stays outside every try block.
  if (!(await getCurrentUser())) redirect("/sign-in");

  const orgSlug = orgSlugSchema.safeParse(formData.get("orgSlug"));
  let actor;
  try {
    actor = orgSlug.success ? await getActor(orgSlug.data) : null;
  } catch {
    return { status: "error", message: UPLOAD_MESSAGES.unavailable };
  }
  if (!actor) return { status: "error", message: UPLOAD_MESSAGES.forbidden };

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
