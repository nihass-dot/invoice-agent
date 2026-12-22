import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createInvoiceQueryRepo } from "./repo";
import { getDownloadLink, getInvoice, listInvoices } from "./service";

/** One page of an organization's invoices (members only, enforced by `list_invoices`). Server Components only. */
export async function getInvoicePage(orgId: string, page: unknown) {
  const supabase = await createSupabaseServerClient();
  return listInvoices({ orgId, page }, { repo: createInvoiceQueryRepo(supabase) });
}

/** One invoice, or null when the caller cannot see it. Server Components and actions only. */
export async function getInvoiceById(invoiceId: string) {
  const supabase = await createSupabaseServerClient();
  return getInvoice({ invoiceId }, { repo: createInvoiceQueryRepo(supabase) });
}

/** A 60-second download link for an invoice of this organization, or why there is none. Route handlers only. */
export async function getInvoiceDownload(orgId: string, invoiceId: string) {
  const supabase = await createSupabaseServerClient();
  return getDownloadLink({ orgId, invoiceId }, { repo: createInvoiceQueryRepo(supabase) });
}
